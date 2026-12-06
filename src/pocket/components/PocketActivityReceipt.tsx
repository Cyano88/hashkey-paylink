import { FullScreenReceiptSurface } from '../../components/UnifiedReceipt'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'
import {useLocation,useNavigate} from 'react-router-dom'
import { pocketActivityAmount, pocketActivityVisibleStatus } from '../lib/pocketActivityPresentation'
import { useState, type ReactNode } from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import type { PocketActivityRow } from '../models/pocketActivity'
import { pocketActivityReceipt, pocketActivityStatus, pocketMovementTitle } from '../lib/pocketReceipt'

export default function PocketActivityReceipt({ row, onClose, onRefund, children }: { row: PocketActivityRow; onClose: () => void; onRefund?: (id: string) => Promise<string>; children?: ReactNode }) {
  const navigate=useNavigate(),location=useLocation()
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const receipt = pocketActivityReceipt(row, { allowPending: true })
  const refundId = row.source === 'bills' ? row.merchantId : undefined
  const statusValue=pocketActivityStatus(row)
  const predictionOrder=row.source==='prediction-order'
  const predictionWithdrawal=row.source==='wallet-withdrawal'&&/prediction/i.test((row.contextLabel||'')+' '+(row.activityLabel||''))
  if(predictionOrder||predictionWithdrawal){
    const failed=['failed','rejected','cancelled','expired','not_submitted'].includes(statusValue)
    const completed=['completed','confirmed','successful','success','settled','won','lost'].includes(statusValue)
    const transactionState=completed?'successful':failed?'failed':'pending'
    const statusLabel=predictionWithdrawal?(completed?'Cash withdrawn':failed?'Withdrawal failed':'Withdrawing'):(['settled','won','lost'].includes(statusValue)?'Settled':completed?'Prediction placed':failed?'Prediction not placed':'Processing')
    const title=predictionOrder?(row.contextLabel||'Prediction'): 'Cash withdrawal'
    const detailsRows:Array<[string,ReactNode]>=[
      ...(predictionOrder?[['Paid with','USDC on Solana'] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal?[['From','World balance'] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal&&row.receivedAmount&&row.destinationAsset?[['Received',row.receivedAmount+' '+row.destinationAsset] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal&&row.destination?[['To',row.destination] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal&&row.recipient?[['To',row.recipient] as [string,ReactNode]]:[]),
      ['Status',statusLabel],['Network',row.chain==='solana'?'Solana':row.chain],['Date',new Date(row.ts).toLocaleString()],
      ...(row.txHash?[['Transaction',row.txHash] as [string,ReactNode]]:[]),
    ]
    return <PocketTransactionSheet title={title} state={transactionState} statusLabel={statusLabel} amount={pocketActivityAmount(row)} detailsRows={detailsRows} footer={<PocketPoweredByWorld compact/>} successHaptic={false} onDone={onClose}/>
  }
  const actions = <>{children}{row.source === 'esim' && <button type="button" className="pocket-cta-primary mt-4 w-full" onClick={() => { onClose(); navigate(POCKET_BASE_PATH + POCKET_ROUTES.esim + '?order=' + encodeURIComponent(row.eventId)) }}>View eSIM</button>}{row.source==='xpay'&&row.xpayCheckoutId&&/^xp_[0-9a-f-]{36}$/.test(row.xpayCheckoutId)&&['pending','failed'].includes(pocketActivityStatus(row))&&<button type="button" className="pocket-cta-primary mt-4 w-full" onClick={()=>{onClose();navigate('/xpay/checkout/'+row.xpayCheckoutId+'?bank='+encodeURIComponent(row.merchantId||'')+'&resume='+encodeURIComponent(row.eventId),{state:{xpayOrigin:location.pathname.includes('/xstocks/')?'xstocks':'stablecoins',xpayReturnTo:location.pathname}})}}>Continue payment</button>}{row.refundAction && refundId && <div className="py-3 text-center">
    <button type="button" disabled={busy} onClick={async () => {if (!onRefund) {onClose();navigate(POCKET_BASE_PATH + POCKET_ROUTES.billsActivity);return}setBusy(true);setMessage('');try{await onRefund(refundId)}catch(error){setMessage(error instanceof Error ? error.message : 'Refund status is unavailable.')}finally{setBusy(false)}}} className="pocket-cta-primary px-5">{busy ? 'Checking refund' : !onRefund ? 'Manage refund' : row.refundAction === 'claim' ? 'Claim refund' : 'Check refund'}</button>
    {message && <p role="status" className="mt-2 text-xs">{message}</p>}
  </div>}</>
  if (receipt) return <FullScreenReceiptSurface receipt={receipt} surface="receipt" onClose={onClose} extraActions={actions} />
  const status = pocketActivityVisibleStatus(row) || statusValue.replace(/_/g, ' ')
  const exchange=row.source==='wallet-bridge'||row.source==='wallet-swap'
  const asset=(row.assetSymbol||'USDC').toUpperCase()
  const detailsRows: Array<[string, ReactNode]> = [
    ...(row.source==='wallet-bridge'&&['refunded','reversed'].includes(pocketActivityStatus(row))&&row.refundAsset?[["Original amount",row.amount+' '+(row.assetSymbol||'USDC')]] as Array<[string,ReactNode]>:[]),
    ...(row.source==='wallet-bridge'&&['refunded','reversed'].includes(pocketActivityStatus(row))&&row.refundAmount&&row.refundAsset?[["Refund received",row.refundAmount+' '+row.refundAsset],["Refund network",row.refundNetwork==='xlayer'?'X Layer':row.refundNetwork||''],...(row.refundTxHash?[["Refund transaction",row.refundTxHash]]:[])] as Array<[string,ReactNode]>:[]),
    ...(['wallet-bridge','wallet-swap'].includes(row.source||'')&&['completed','confirmed','successful','success'].includes(pocketActivityStatus(row))&&row.receivedAmount&&row.destinationAsset?[["Paid with",row.amount+' '+(row.assetSymbol||'USDC')],["Received",row.receivedAmount+' '+row.destinationAsset],...(row.destination?[["Destination network",row.destination]]:[]),...(row.destinationTxHash?[["Destination transaction",row.destinationTxHash]]:[])] as Array<[string,ReactNode]>:[]),
    ['Status', <span className="capitalize">{status}</span>],
    ...(row.direction === 'in' && row.payer ? [['From', row.payer] as [string, ReactNode]] : []),
    ...(row.direction !== 'in' && row.recipient ? [['To', row.recipient] as [string, ReactNode]] : []),
    ...(row.feeAmount ? [['Fees', row.feeAmount + ' ' + (row.assetSymbol || 'USDC')] as [string, ReactNode]] : []),
    ['Network', <span className="capitalize">{row.chain}</span>],
    ['Date', new Date(row.ts).toLocaleString()],
  ]
  return <PocketBottomSheet title={pocketMovementTitle(row)} onClose={onClose} showCloseButton={false} dismissOnBackdrop={false} dismissible={!busy}>
    {exchange&&['USDC','USDT'].includes(asset)&&<img src={asset==='USDT'?'/brand/usdt.svg':'/brand/usdc-circle-logo.png'} alt={asset} className="mx-auto h-14 w-14 shrink-0 rounded-full grayscale contrast-200 dark:invert"/>}
    <h2 className={`${exchange?'mt-3 ':''}mb-2 text-center text-base font-semibold`}>{exchange?(row.source==='wallet-bridge'?'Bridge':'Swap'):pocketMovementTitle(row)}</h2>
    <p className="mb-5 text-center text-xl font-semibold">{pocketActivityAmount(row)}</p>
    <PocketTransactionDetails rows={detailsRows} />
    {actions}
    <button type="button" className="pocket-cta-primary mt-4 w-full" disabled={busy} onClick={onClose}>Done</button>
  </PocketBottomSheet>
}
