import PocketPredictIcon from './PocketPredictIcon'
import {cashSummary,WorldReceiptUnits,worldReceiptDate} from './PocketWorldReceipt'
import {yearContract} from '../lib/yearContract'
import {stockCashCredit,isStockFundingRow} from '../lib/pocketActivityPresentation'
import PocketStockFundingResult from './PocketStockFundingResult'
import { FullScreenReceiptSurface } from '../../components/UnifiedReceipt'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'
import {useLocation,useNavigate} from 'react-router-dom'
import { pocketActivityAmount, pocketActivityVisibleStatus } from '../lib/pocketActivityPresentation'
import { useState, type ReactNode } from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import type { PocketActivityRow } from '../models/pocketActivity'
import { pocketActivityReceipt, pocketActivityStatus, pocketMovementTitle } from '../lib/pocketReceipt'

export default function PocketActivityReceipt({ row, onClose, onRefund, children }: { row: PocketActivityRow; onClose: () => void; onRefund?: (id: string) => Promise<string>; children?: ReactNode }) {
  const navigate=useNavigate(),location=useLocation()
  const [busy,setBusy] = useState(false)
  const [message,setMessage] = useState('')
  const displayCurrency=usePocketDisplayCurrency()
  const receipt = pocketActivityReceipt(row, { allowPending: true })
  const refundId = row.source === 'bills' ? row.merchantId : undefined
  const statusValue=pocketActivityStatus(row)
  if(isStockFundingRow(row)){
    const refunded=['refunded','reversed'].includes(statusValue)
    const notSent=['not_submitted','cancelled'].includes(statusValue)
    const failed=notSent||['failed','expired','rejected'].includes(statusValue)
    const delivered=stockCashCredit(row)
    return <PocketStockFundingResult receiptOnly state={refunded?'reversed':failed?'failed':delivered?'successful':'pending'}
      notSent={notSent} amount={row.amount} asset={row.assetSymbol||'USDC'} source={row.chain} received={row.receivedAmount}
      fee={row.feeAmount} reference={row.providerReference||row.eventId} createdAt={row.ts} onDone={onClose}
      refundAmount={row.refundAmount||''} refundNetwork={row.refundNetwork||''} refundAsset={row.refundAsset||''}
      transaction={refunded?row.refundTxHash:row.destinationTxHash||row.txHash}/>
  }
  const predictionOrder=row.source==='prediction-order'
  const predictionWithdrawal=row.source==='wallet-withdrawal'&&/prediction/i.test((row.contextLabel||'')+' '+(row.activityLabel||''))
  if(row.source==='wallet-withdrawal'&&row.activityLabel==='World cash deposit'){
    const completed=['confirmed','completed','successful','success','settled'].includes(statusValue)
    const failed=['failed','expired','not_submitted','cancelled'].includes(statusValue)
    return <PocketTransactionSheet title="World cash deposit" headerIcon={<PocketPredictIcon className="h-5 w-5"/>} detailsHeroIcon={<PocketPredictIcon className="h-14 w-14"/>} state={completed?'successful':failed?'failed':'pending'} statusLabel={completed?'Cash deposited':failed?'Deposit failed':'Checking deposit'} amountContent={completed&&row.receivedAmount?<WorldReceiptUnits amount={row.receivedAmount} symbol="CASH"/>:<WorldReceiptUnits amount={row.amount} symbol="USDC"/>} detailsReceipt detailsRows={[
      ['From','Pocket Solana wallet'],[completed?'Paid with':'Amount',<WorldReceiptUnits amount={row.amount} symbol="USDC"/>],['To','World balance'],
      ...(row.feeAmount?[['Network cost',<WorldReceiptUnits amount={row.feeAmount} symbol={row.feeAsset||'SOL'} fee/>] as [string,ReactNode]]:[]),
      ['Network','Solana'],...(row.ts>0?[['Date',worldReceiptDate(row.ts)] as [string,ReactNode]]:[]),['Reference',row.eventId],
      ...(row.txHash?[['Transaction',row.txHash] as [string,ReactNode]]:[])
    ]} footer={<PocketPoweredByWorld compact/>} onDone={onClose} successHaptic={false}/>
  }
  if(predictionOrder||predictionWithdrawal){
    const notSent=statusValue==='not_submitted'
    const notBroadcast=notSent||statusValue==='cancelled'
    const failed=['failed','rejected','cancelled','expired','not_submitted'].includes(statusValue)
    const completed=['completed','confirmed','successful','success','settled','won','lost'].includes(statusValue)
    const failedSale=predictionOrder&&row.activityLabel==='Prediction sale'&&failed
    const transactionState=completed?'successful':failed?'failed':'pending'
    const statusLabel=predictionWithdrawal?(completed?'Cash withdrawn':notSent?'Withdrawal not sent':statusValue==='cancelled'?'Withdrawal cancelled':failed?'Withdrawal failed':'Withdrawing'):row.activityLabel==='Prediction sale'?(completed?'Position sold':failed?'Sale failed':'Selling'):(row.predictionResult==='won'?'Settled · Won':row.predictionResult==='lost'?'Settled · Lost':['settled','won','lost'].includes(statusValue)?'Settled':completed?'Prediction placed':failed?'Prediction not placed':'Processing')
    const title=predictionOrder?(row.contextLabel||'Prediction'): 'Cash withdrawal'
    const amountNumber=row.amount?Number(row.amount):NaN
    const amountLabel=Number.isFinite(amountNumber)?new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:6}).format(amountNumber):row.amount
    const assetSource=row.predictionTicker||row.memo||row.contextLabel||''
    const assetMatch=/\b(?:WX)?(BTC|ANT|NVDA|ZEC|ETH|SOL|XRP|HYPE)(?=\d+M|\b)/i.exec(assetSource)
    const predictionAsset=yearContract(row.predictionTicker)?.asset||assetMatch?.[1]?.toUpperCase()||(/\bethereum\b/i.test(assetSource)?'ETH':/\bsolana\b/i.test(assetSource)?'SOL':/\bxrp|ripple\b/i.test(assetSource)?'XRP':/\bhyperliquid\b/i.test(assetSource)?'HYPE':/\banthropic\b/i.test(assetSource)?'ANT':/\bnvidia\b/i.test(assetSource)?'NVDA':/\bzcash\b/i.test(assetSource)?'ZEC':'BTC')
    const detailsHeroIcon=predictionWithdrawal?<PocketPredictIcon className="h-14 w-14"/>:<PocketPredictionAssetIcon asset={predictionAsset} size={56}/>
    const usd=(value:number)=>value>0&&value<0.01?'< $0.01':value.toLocaleString('en-US',{style:'currency',currency:'USD'})
    const localEquivalent=Number.isFinite(amountNumber)&&displayCurrency==='USDC'&&row.predictionResult?<span className="mt-1 block min-h-4 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400">{usd(amountNumber)}</span>:null
    const outcomeSign=predictionOrder?(row.predictionResult==='won'?'+':row.predictionResult==='lost'?'−':''):''
    const amountContent=!Number.isFinite(amountNumber)?undefined:<span className="flex flex-col items-center"><WorldReceiptUnits amount={predictionWithdrawal&&completed&&Number.isFinite(amountNumber)?cashSummary(amountNumber):outcomeSign+amountLabel} symbol={predictionWithdrawal||row.predictionResult==='won'||row.assetSymbol==='CASH'?'CASH':'USDC'}/>{predictionWithdrawal&&displayCurrency==='USDC'?null:localEquivalent}</span>
    const detailsAmountContent=predictionWithdrawal?<WorldReceiptUnits amount={amountLabel} symbol="CASH"/>:undefined
    const detailsRows:Array<[string,ReactNode]>=[
      ...(predictionWithdrawal?[['From','World balance'] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal&&completed&&row.receivedAmount&&row.destinationAsset?[['Received',<WorldReceiptUnits amount={row.receivedAmount} symbol={row.destinationAsset}/>] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal?[['To',row.destination||row.recipient||'Pocket Solana wallet'] as [string,ReactNode]]:[]),
      ...(predictionWithdrawal&&!notBroadcast&&row.feeAmount?[['Network cost',<WorldReceiptUnits amount={row.feeAmount} symbol={row.feeAsset||'SOL'} fee/>] as [string,ReactNode]]:[]),
      ...(predictionOrder&&failed?[['Reason',row.failureReason==='price_moved'?failedSale?'Price moved beyond the reviewed limit. Your position was not sold.':'Price moved beyond the reviewed limit. Your stake was not spent.':row.failureReason==='transaction_failed'?failedSale?'The sale failed on Solana. Your position remains open; a network fee was charged.':'The order failed on Solana. Your stake was not spent; a network fee was charged.':row.failureReason==='order_expired'?'The sale did not complete. Your position remains open.':failedSale?'The sale did not complete.':'The order did not complete.'] as [string,ReactNode]]:[]),
      ...(row.predictionResult?[['Result',row.predictionResult==='won'?'Won · Total payout':'Lost'] as [string,ReactNode]]:[]),
      ...(row.predictionResult&&Number.isFinite(row.predictionCostUsd)?[['Stake',usd(row.predictionCostUsd!)] as [string,ReactNode]]:[]),
      ...(row.predictionResult&&Number.isFinite(row.predictionPnlUsd)?[['Net P&L',(row.predictionPnlUsd!<0?'−':row.predictionPnlUsd!>0?'+':'')+usd(Math.abs(row.predictionPnlUsd!))] as [string,ReactNode]]:[]),
      ...(predictionOrder&&!notBroadcast&&row.feeAmount?[['Network cost',<WorldReceiptUnits amount={row.feeAmount} symbol={row.feeAsset||'SOL'} fee/>] as [string,ReactNode]]:[]),
      ['Network',row.chain==='solana'?'Solana':row.chain],...(row.ts>0?[['Date',worldReceiptDate(row.ts)] as [string,ReactNode]]:[]),
      ...(row.eventId?[['Reference',row.eventId] as [string,ReactNode]]:[]),
      ...(row.txHash&&!notBroadcast?[['Transaction',row.txHash] as [string,ReactNode]]:[]),
    ]
    return <PocketTransactionSheet title={title} headerIcon={predictionWithdrawal?<PocketPredictIcon className="h-5 w-5"/>:<PocketPredictionAssetIcon asset={predictionAsset} size={20}/>} detailsHeroIcon={detailsHeroIcon} state={transactionState} statusLabel={statusLabel} amountContent={amountContent} detailsAmountContent={detailsAmountContent} detailsRows={detailsRows} detailsReceipt detailsDoneLabel="Done" footer={<PocketPoweredByWorld compact/>} successHaptic={false} onDone={onClose}/>
  }
  const localSend=row.source==='wallet-withdrawal'&&row.eventId.startsWith('send:')
  const sendNotice=localSend&&statusValue==='failed'?row.failureReason:
    localSend&&!row.txHash&&['pending','processing','submitted'].includes(statusValue)?
      'Confirmation is pending. Do not resend. If this continues, contact support with this reference.':null
  const actions = <>{sendNotice&&<p role="status" className="my-3 text-center text-xs text-gray-600 dark:text-gray-300">{sendNotice}</p>}{children}{row.source === 'esim' && <button type="button" className="pocket-cta-primary mt-4 w-full" onClick={() => { onClose(); navigate(POCKET_BASE_PATH + POCKET_ROUTES.esim + '?order=' + encodeURIComponent(row.eventId)) }}>View eSIM</button>}{row.source==='xpay'&&row.xpayCheckoutId&&/^xp_[0-9a-f-]{36}$/.test(row.xpayCheckoutId)&&['pending','failed'].includes(pocketActivityStatus(row))&&<button type="button" className="pocket-cta-primary mt-4 w-full" onClick={()=>{onClose();navigate('/xpay/checkout/'+row.xpayCheckoutId+'?bank='+encodeURIComponent(row.merchantId||'')+'&resume='+encodeURIComponent(row.eventId),{state:{xpayOrigin:location.pathname.includes('/xstocks/')?'xstocks':'stablecoins',xpayReturnTo:location.pathname}})}}>Continue payment</button>}{row.refundAction && refundId && <div className="py-3 text-center">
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
