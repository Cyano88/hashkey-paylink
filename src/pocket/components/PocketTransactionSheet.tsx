import {PocketSkeletonBar} from './PocketContentSkeletons'
import {MoneyText} from '../../components/MoneyText'
import {payerCheckoutFeeRows} from '../../lib/payerCheckoutFees'
import {localCurrencyAmount} from '../lib/pocketDisplayCurrency'
import usePocketSuccessHaptic from '../hooks/usePocketSuccessHaptic'
import PocketLocalEquivalent from './PocketLocalEquivalent'
import PocketTransactionDetails from './PocketTransactionDetails'
import { formatPocketPaymentAmount } from '../lib/pocketMoney'
import { Children, useEffect, useRef, useState, type ReactNode } from 'react'
import { FullScreenReceiptSurface } from '../../components/UnifiedReceipt'
import { type PaylinkReceipt } from '../../lib/paymentReceiptPdf'
import PocketBottomSheet from './PocketBottomSheet'
import PocketGetApp from './PocketGetApp'
import { Check, X, Undo2 } from './PocketIcons'

export type PocketTransactionState = 'successful' | 'pending' | 'failed' | 'reversed'
export default function PocketTransactionSheet({ title, state, statusLabel, amount, amountContent, detailsAmountContent, detail, receipt, receiptPending = false, onDone, inline = false, embedded = false, children, detailsRows, statusAction, footer, headerIcon, detailsHeroIcon, successHaptic = true, detailsActionLabel = 'View details', detailsDoneLabel, detailsReceipt = false }: {
  embedded?: boolean; statusAction?: ReactNode; detailsRows?: Array<[string, ReactNode]>; statusLabel?: string; title: string; state: PocketTransactionState; amount?: string; amountContent?: ReactNode; detailsAmountContent?: ReactNode; headerIcon?: ReactNode; detail?: string; receiptPending?: boolean
  detailsActionLabel?: string; detailsDoneLabel?: string; detailsReceipt?: boolean; detailsHeroIcon?: ReactNode
  receipt?: PaylinkReceipt | null; onDone: () => void; inline?: boolean; children?: ReactNode; footer?: ReactNode; successHaptic?: boolean
}) {
  const [viewReceipt, setViewReceipt] = useState(false)
  usePocketSuccessHaptic(successHaptic && state === 'successful')
  const [viewDetails, setViewDetails] = useState(false)
  const previousState=useRef(state)
  useEffect(()=>{
    if(previousState.current==='pending'&&state!=='pending'){
      setViewDetails(false)
      setViewReceipt(false)
    }
    previousState.current=state
  },[state])
  const hasAction = state !== 'successful' && Children.toArray(statusAction).length > 0
  const canViewDetails = !receipt && Boolean(detailsRows?.length || Children.toArray(children).length)
  const canViewReceipt = Boolean(receipt)
  const localAmount = !receipt?.payerFees && receipt?.amountNgn && Number.isFinite(Number(receipt.amountNgn)) && (!receipt.asset || receipt.asset === 'USDC' || receipt.asset === 'USDT')
    ? localCurrencyAmount(Number(receipt.amountNgn),receipt.fiatCurrency === 'UGX' ? 'UGX' : receipt.fiatCurrency === 'KES' ? 'KES' : 'NGN') : undefined
  const usdcEquivalent = receipt?.payerFees ? payerCheckoutFeeRows(receipt.amount,receipt.payerFees)[3].value : receipt && (!receipt.asset || receipt.asset === 'USDC' || receipt.asset === 'USDT') && receipt.amount !== '' && Number.isFinite(Number(receipt.amount))
    ? `${formatPocketPaymentAmount(Number(receipt.amount))} ${receipt.asset || 'USDC'}` : undefined
  const label = statusLabel || (state === 'successful' ? 'Successful' : state === 'failed' ? 'Failed' : state === 'reversed' ? 'Reversed' : 'Processing')
  const Icon = label.toLowerCase().startsWith('refund') ? Undo2 : state === 'failed' ? X : Undo2
  if (viewReceipt && receipt) return <FullScreenReceiptSurface receipt={receipt} surface="receipt" onClose={() => setViewReceipt(false)} extraActions={children} />
  if (viewDetails) return <PocketBottomSheet title={title} onClose={() => setViewDetails(false)} showCloseButton={false} dismissOnBackdrop={false}>
    {detailsReceipt?<div className="mb-5 flex flex-col items-center text-center">
      {detailsHeroIcon&&<span aria-hidden="true" className="mb-3 flex h-14 w-14 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full [&>img]:h-full [&>img]:w-full">{detailsHeroIcon}</span>}
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      {!receiptPending&&(detailsAmountContent||amountContent||amount)&&<p className="text-xl font-semibold tabular-nums">{detailsAmountContent||amountContent||<MoneyText>{amount}</MoneyText>}</p>}
    </div>:!detailsDoneLabel&&<h2 className="mb-5 text-base font-bold">{title}</h2>}
    <PocketTransactionDetails rows={detailsRows || []}/>{detail&&<p className="mb-4 text-sm text-gray-500 dark:text-gray-400">{detail}</p>}{children}{detailsReceipt&&footer&&<div className="mt-3">{footer}</div>}{detailsDoneLabel&&<button type="button" onClick={()=>setViewDetails(false)} className="pocket-cta-primary mt-5 w-full">{detailsDoneLabel}</button>}
  </PocketBottomSheet>
  const content = <>
    {inline && !embedded && <p className="text-right text-xs font-semibold text-gray-500 dark:text-gray-400">{title}</p>}
    <div data-pocket-status-core className="flex h-48 shrink-0 flex-col items-center pt-1 text-center" role="status" aria-live="polite">
      {state === 'successful' ? <span className="mx-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-green-600 text-white"><Check aria-hidden="true" strokeWidth={2.5} className="h-8 w-8" /></span> : <span className={`mx-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full ${state === 'pending' ? '' : state === 'failed' ? 'bg-red-50 text-red-500 dark:bg-red-400/10' : 'bg-blue-50 text-blue-500 dark:bg-blue-400/10'}`}>{state === 'pending' ? <span aria-hidden="true" className="h-9 w-9 rounded-full border-2 border-gray-200 border-t-gray-500 animate-spin [animation-duration:1.5s] motion-reduce:animate-none dark:border-gray-700 dark:border-t-gray-300"/> : <Icon aria-hidden="true" className="h-9 w-9"/>}</span>}
      <h1 className="mt-3 text-xl font-bold tracking-tight">{label}</h1>
      {!receiptPending && (usdcEquivalent || amount || localAmount || amountContent) && <p className="mt-2 text-lg font-semibold tabular-nums">{amountContent || <MoneyText>{localAmount || usdcEquivalent || amount}</MoneyText>}</p>}
      <div className="mt-1 h-8 w-full shrink-0 overflow-y-auto text-xs leading-4 text-gray-500 dark:text-gray-400">
        {receiptPending && <div role="status" aria-label="Loading verified receipt" aria-busy="true" className="pt-1"><PocketSkeletonBar className="mx-auto h-3 w-36"/></div>}
        {usdcEquivalent && receipt && (localAmount ? <p><MoneyText>{usdcEquivalent}</MoneyText></p> : <PocketLocalEquivalent asset={receipt.asset === 'USDT' ? 'USDT' : 'USDC'} amount={receipt.payerFees?Number(receipt.payerFees.totalUnits)/1e6:Number(receipt.amount)} className="text-xs leading-4 text-gray-500 dark:text-gray-400" />)}
        {state !== 'successful' && detail && <p className="mx-auto max-w-sm">{detail}</p>}
      </div>
    </div>
    {footer && <div className="mt-2">{footer}</div>}
    {(!embedded || canViewReceipt || canViewDetails || hasAction) && <div data-pocket-status-actions className={`mt-4 grid h-12 items-stretch gap-3 [&>button]:h-12 [&>button]:min-w-0 [&>button]:px-2 [&>button]:py-1 ${hasAction && !inline ? 'grid-cols-3' : (canViewReceipt || canViewDetails) && !inline ? 'grid-cols-2' : 'grid-cols-1'}`}>
      {canViewReceipt && <button type="button" onClick={() => setViewReceipt(true)} className="pocket-cta-secondary">View receipt</button>}
      {canViewDetails && <button type="button" onClick={() => setViewDetails(true)} className="pocket-cta-secondary">{detailsActionLabel}</button>}
      {hasAction && statusAction}
      {!inline && <button type="button" onClick={onDone} className="pocket-cta-primary ">Done</button>}
    </div>}
    {inline && state === 'successful' && <PocketGetApp />}
  </>
  return inline ? <section className={embedded ? 'font-sans' : 'font-sans rounded-3xl border border-gray-100 p-5 dark:border-white/10'}>{content}</section> : <PocketBottomSheet title={label} headerLabel={title} headerIcon={headerIcon} onClose={onDone} dismissible={false} showCloseButton={false} dismissOnBackdrop={false}>{content}</PocketBottomSheet>
}
