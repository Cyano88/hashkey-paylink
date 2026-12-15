import {PocketCashPaidAmount} from './PocketCashPaidAmount'
import {bankCashPaidAmount} from '../../lib/paymentReceiptPdf'
import {PocketSkeletonBar} from './PocketContentSkeletons'
import {MoneyText} from '../../components/MoneyText'
import {payerCheckoutFeeRows} from '../../lib/payerCheckoutFees'
import {localCurrencyAmount} from '../lib/pocketDisplayCurrency'
import {pocketKeypadHaptic} from '../lib/pocketKeypadHaptic'
import usePocketSuccessHaptic from '../hooks/usePocketSuccessHaptic'
import PocketLocalEquivalent from './PocketLocalEquivalent'
import PocketTransactionDetails from './PocketTransactionDetails'
import { formatPocketPaymentAmount } from '../lib/pocketMoney'
import { Children, useEffect, useRef, useState, type ReactNode } from 'react'
import { FullScreenReceiptSurface } from '../../components/UnifiedReceipt'
import { type PaylinkReceipt } from '../../lib/paymentReceiptPdf'
import PocketBottomSheet from './PocketBottomSheet'
import PocketGetApp from './PocketGetApp'
import { Check, Clock3, X, Undo2, Landmark, Phone, Wifi, Tv, Lightbulb, Receipt } from './PocketIcons'

export type PocketTransactionState = 'successful' | 'pending' | 'failed' | 'reversed'
export default function PocketTransactionSheet({ title, state, statusLabel, amount, amountContent, detailsAmountContent, detailsLabel, detailsActionLabel = detailsLabel || 'View details', detailsDoneLabel, detailsReceipt = false, detailsHeroIcon, detail, receipt, receiptPending = false, onDone, inline = false, embedded = false, children, detailsRows, statusAction, detailsSheet, successSummary, successAction, headerIcon, footer, stockTrade = false, receiptOnly = false, predictSuccess = false, cashTopUp = false, successHaptic = true }: {
  amountContent?:ReactNode; detailsAmountContent?:ReactNode; detailsLabel?:string; detailsHeroIcon?: ReactNode; headerIcon?: ReactNode; successSummary?: ReactNode; successAction?: ReactNode; footer?:ReactNode; stockTrade?:boolean; receiptOnly?:boolean; predictSuccess?:boolean; cashTopUp?:boolean; successHaptic?:boolean;
  detailsActionLabel?:string; detailsDoneLabel?:string; detailsReceipt?:boolean;
  detailsSheet?: (onBack: () => void) => ReactNode; embedded?: boolean; statusAction?: ReactNode; detailsRows?: Array<[string, ReactNode]>; statusLabel?: string; title: string; state: PocketTransactionState; amount?: string; detail?: string; receiptPending?: boolean
  receipt?: PaylinkReceipt | null; onDone: () => void; inline?: boolean; children?: ReactNode
}) {
  const [viewReceipt, setViewReceipt] = useState(false)
  const bankTransfer = receipt?.source === 'bank-withdraw'
  const showSuccess = successHaptic && state === 'successful'
  const celebrate = (bankTransfer || cashTopUp || predictSuccess || stockTrade) && showSuccess
  usePocketSuccessHaptic(showSuccess)
  useEffect(() => {
    if (!celebrate) return
    const secondTap = window.setTimeout(pocketKeypadHaptic, 110)
    return () => window.clearTimeout(secondTap)
  }, [celebrate])
  const [viewDetails, setViewDetails] = useState(false)
  const successBadge = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (celebrate) successBadge.current?.classList.add('pocket-bank-success-pop')
  }, [celebrate])
  const previousState=useRef(state)
  useEffect(()=>{
    if(previousState.current==='pending'&&state!=='pending'){
      setViewDetails(false)
      setViewReceipt(false)
    }
    previousState.current=state
  },[state])
  const hasAction = state !== 'successful' && Children.toArray(statusAction).length > 0
  const hasSuccessAction = state === 'successful' && Children.toArray(successAction).length > 0
  const canViewDetails = !receipt && Boolean(detailsSheet || detailsRows?.length || Children.toArray(children).length)
  const canViewReceipt = Boolean(receipt)
  const localAmount = !receipt?.payerFees && receipt?.amountNgn && Number.isFinite(Number(receipt.amountNgn)) && (!receipt.asset || ['USD','USDC','USDT'].includes(receipt.asset))
    ? localCurrencyAmount(Number(receipt.amountNgn),receipt.fiatCurrency === 'UGX' ? 'UGX' : receipt.fiatCurrency === 'KES' ? 'KES' : 'NGN') : undefined
  const paymentEquivalent = receipt?.payerFees ? payerCheckoutFeeRows(receipt.amount,receipt.payerFees)[3].value : receipt && (!receipt.asset || ['USD','USDC','USDT'].includes(receipt.asset)) && receipt.amount !== '' && Number.isFinite(Number(receipt.amount))
    ? `${receipt.asset || 'USDC'} ${formatPocketPaymentAmount(Number(receipt.amount))}` : undefined
  const cashPaid = receipt && paymentEquivalent && !receipt.payerFees ? bankCashPaidAmount(receipt,'Paid with',paymentEquivalent) : null
  const label = statusLabel || (state === 'successful' ? 'Successful' : state === 'failed' ? 'Failed' : state === 'reversed' ? 'Reversed' : 'Processing')
  const Icon = label.toLowerCase().startsWith('refund') ? Undo2 : state === 'failed' ? X : state === 'reversed' ? Undo2 : Clock3
  const billIcons:Record<string,typeof Phone>={airtime:Phone,data:Wifi,tv:Tv,electricity:Lightbulb}
  const ServiceIcon=receipt?.source==='bank-withdraw'?Landmark:receipt?.source==='bills'?(billIcons[receipt.type||'']||Receipt):undefined
  const categoryIcon=headerIcon||(ServiceIcon?<ServiceIcon/>:undefined)
  const header = categoryIcon ? <span className="inline-flex max-w-full items-center gap-1.5 align-middle"><span aria-hidden="true" className="flex h-4 w-4 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full [&>img]:h-full [&>img]:w-full">{categoryIcon}</span><span className="truncate">{title}</span></span> : title
  if (viewReceipt && receipt) return <FullScreenReceiptSurface receipt={receipt} surface="receipt" onClose={() => setViewReceipt(false)} extraActions={children} />
  if (viewDetails && detailsSheet && !detailsReceipt) return <>{detailsSheet(() => setViewDetails(false))}</>
  const closeDetails=receiptOnly?onDone:()=>setViewDetails(false)
  if (receiptOnly||viewDetails) return <PocketBottomSheet headerLabel={stockTrade?<span className="inline-flex items-center gap-1.5 align-middle"><span aria-hidden="true" className="h-4 w-4 [&>svg]:h-full [&>svg]:w-full">{categoryIcon}</span>Stocks</span>:undefined} swipeToClose={stockTrade || predictSuccess || detailsReceipt} title={title} onClose={state!=='pending'&&(stockTrade||predictSuccess||detailsReceipt)?onDone:closeDetails} showCloseButton={false} dismissOnBackdrop={false}>
    {detailsReceipt?<div className="mb-5 flex flex-col items-center text-center">
      {detailsHeroIcon&&<span aria-hidden={stockTrade?undefined:true} className="mb-3 flex h-14 w-14 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full [&>img]:h-full [&>img]:w-full">{detailsHeroIcon}</span>}
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      {!receiptPending&&(detailsAmountContent||amountContent||amount)&&<p className="text-xl font-semibold tabular-nums">{detailsAmountContent||amountContent||<MoneyText>{amount}</MoneyText>}</p>}
    </div>:!detailsDoneLabel&&<h2 className="mb-5 text-base font-bold">{title}</h2>}
    <PocketTransactionDetails compact={stockTrade} rows={detailsRows || []} />{detail && <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">{detail}</p>}{children}{detailsReceipt&&footer&&<div className="mt-3">{footer}</div>}{detailsDoneLabel&&<button type="button" onClick={closeDetails} className="pocket-cta-primary mt-5 w-full">{detailsDoneLabel}</button>}
  </PocketBottomSheet>
  const content = <>
    {inline && !embedded && <p className="text-right text-xs font-semibold text-gray-500 dark:text-gray-400">{header}</p>}
    <div data-pocket-status-core className="flex h-48 shrink-0 flex-col items-center pt-1 text-center" role="status" aria-live="polite">
      {state === 'successful' ? <span ref={successBadge} className="mx-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-green-600 text-white"><Check aria-hidden="true" strokeWidth={2.5} className="h-8 w-8" /></span> : <span className={`mx-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full ${state === 'failed' ? 'bg-red-50 text-red-500 dark:bg-red-400/10' : 'bg-blue-50 text-blue-500 dark:bg-blue-400/10'}`}><Icon aria-hidden="true" className="h-9 w-9" /></span>}
      <h1 className="mt-3 text-xl font-bold tracking-tight">{label}</h1>
      {!receiptPending && (amountContent || paymentEquivalent || amount || localAmount) && <p className="mt-2 text-lg font-semibold tabular-nums">{amountContent??<MoneyText>{localAmount || paymentEquivalent || amount}</MoneyText>}</p>}
      <div className={`${state === 'successful' && successSummary ? 'h-11' : 'h-8'} mt-1 w-full shrink-0 overflow-y-auto text-xs leading-4 text-gray-500 dark:text-gray-400`}>
        {receiptPending ? <div role="status" aria-label="Loading verified receipt" aria-busy="true" className="pt-1"><PocketSkeletonBar className="mx-auto h-3 w-36"/></div> : state === 'successful' && successSummary}
        {paymentEquivalent && receipt && (localAmount ? <p>{cashPaid ? <PocketCashPaidAmount amount={cashPaid}/> : <MoneyText>{paymentEquivalent}</MoneyText>}</p> : receipt.asset!=='USD'&&<PocketLocalEquivalent asset={receipt.asset === 'USDT' ? 'USDT' : 'USDC'} amount={receipt.payerFees?Number(receipt.payerFees.totalUnits)/1e6:Number(receipt.amount)} className="text-xs leading-4 text-gray-500 dark:text-gray-400" />)}
        {state !== 'successful' && detail && <p className="mx-auto max-w-sm">{detail}</p>}
      </div>
    </div>
    {footer && <div className="mt-2">{footer}</div>}
    {(!embedded || canViewReceipt || canViewDetails || hasAction || hasSuccessAction) && <div data-pocket-status-actions className={`mt-4 grid h-12 items-stretch gap-3 [&>button]:h-12 [&>button]:min-w-0 [&>button]:px-2 [&>button]:py-1 ${hasAction && !inline ? 'grid-cols-3' : (canViewReceipt || canViewDetails || hasSuccessAction) && !inline ? 'grid-cols-2' : 'grid-cols-1'}`}>
      {canViewReceipt && <button type="button" onClick={() => setViewReceipt(true)} className="pocket-cta-secondary">View receipt</button>}
      {canViewDetails && <button type="button" onClick={() => setViewDetails(true)} className="pocket-cta-secondary">{detailsActionLabel}</button>}
      {hasAction && statusAction}
      {hasSuccessAction && successAction}
      {!inline && <button type="button" onClick={onDone} className={hasSuccessAction ? 'pocket-cta-secondary' : 'pocket-cta-primary'}>Done</button>}
    </div>}
    {inline && state === 'successful' && <PocketGetApp />}
  </>
  return inline ? <section className={embedded ? 'font-sans' : 'font-sans rounded-3xl border border-gray-100 p-5 dark:border-white/10'}>{content}</section> : <PocketBottomSheet title={label} headerLabel={header} onClose={onDone} swipeToClose={cashTopUp || predictSuccess || stockTrade || detailsReceipt} dismissible={(cashTopUp || predictSuccess || stockTrade || detailsReceipt) && state !== 'pending'} showCloseButton={false} dismissOnBackdrop={false}>{content}</PocketBottomSheet>
}
