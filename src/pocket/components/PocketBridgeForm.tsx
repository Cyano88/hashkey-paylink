import PocketStockFundingReview from './PocketStockFundingReview'
import {StockCashEntry} from './PocketCashEntrySheet'
import {WorldReceiptUnits} from './PocketWorldReceipt'
import {SwapEntryContext,SwapPickerContext,type SwapSide} from './PocketSwapPicker'
import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {MoneyText,MoneyAmount} from '../../components/MoneyText'
import { Wallet } from './PocketIcons'
import {POCKET_BRIDGE_SUBMISSION_WINDOW_MS} from '../lib/pocketBridgeQuoteTiming'
import {selectorFiatEstimate,usePocketSelectorValuation} from './PocketSelectorValuation'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {pocketBridgeAmountIssue} from '../lib/pocketBridgeAmountIssue'
import {usePocketExchangeCancel} from './PocketExchangeCancelContext'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {pocketPricingMessage} from '../lib/pocketPricingMessage'
import PocketAmountKeypad from './PocketAmountKeypad'
import PocketExchangeLayout from './PocketExchangeLayout'
import { PocketQuoteSkeleton } from './PocketContentSkeletons'
import PocketAmountShimmer from './PocketAmountShimmer'
import {useContext,useEffect,useState,useRef,type ReactNode} from 'react'
import { ConversionRefreshButton } from './PocketConversionReview'
import PocketSwapConfirmationSheet from './PocketSwapConfirmationSheet'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketActionFeedback from './PocketActionFeedback'
import usePocketQuoteExpired from '../hooks/usePocketQuoteExpired'
import {POCKET_SWAP_REVIEW_WINDOW_MS} from '../lib/pocketSwapReviewWindow'
import {pocketPercentage} from '../lib/pocketAmountPresets'
import {sortPocketNetworks} from '../lib/pocketNetworkOrder'
import PocketSlideAction from './PocketSlideAction'
import {PocketBridgeTrackingContext,type PocketBridgeReview} from './PocketBridgeTrackingContext'
import PocketSelect, {type PocketSelectOption} from './PocketSelect'
import {formatPocketDisplayAmount} from '../lib/pocketMoney'

export type PocketBridgeFieldState={availableEquivalent?:string;amount:string;output?:string;inputUsd?:string;outputUsd?:string;loading:boolean;outputUnavailable:boolean;inputLoading:boolean;disabled:boolean}
export type PocketBridgeFormProps = {
  /** The cross-asset adapter supplies route-bound selectors; existing rails keep their layout. */
  renderFields?(state:PocketBridgeFieldState):ReactNode
  uniformAssetFields?:boolean
  fixedLayout?:boolean
  destinationBalance?:number|string
  destinationAsset?:string
  decimals?:number
  cashFunding?:boolean
  fixedCashDestination?:boolean
  onCancel?():Promise<unknown>|unknown
  onReverse?():void
  feedback?:string;routeUnavailable?:boolean;reviewDisabled?:boolean
  processing?:boolean
  reviewSheet?:boolean
  reviewBusy?:boolean
  cancelled?:boolean
  onRefresh?():unknown
  displayBalance?:number|string;balanceLoading?:boolean;balanceFailed?:boolean;balanceUnavailable?:boolean
  hideQuoteDetails?:boolean
  compact?:boolean
  exactQuoteAmounts?:boolean
  amountHint?:string; asset:string; hidden?:boolean; disabled:boolean
  source:string; destination:string; sources:PocketSelectOption[]; destinations:PocketSelectOption[]
  onSource(value:string):void; onDestination(value:string):void
  balance?:number|string; amount:string; onAmount(value:string):void; onMax():void; maxDisabled?:boolean
  quote?:PocketBridgeReview|null
  quoteLoading?:boolean;maxLoading?:boolean
  children:ReactNode
}

/** One visible form for both bridge rails; provider-specific execution stays outside. */
export default function PocketBridgeForm(p:PocketBridgeFormProps){
  const stock=useContext(StockCashEntry)&&p.destination==='xlayer'&&p.destinationAsset==='USDC'
  const convert=useContext(SwapEntryContext)
  const consolidated=convert&&!p.renderFields&&!p.fixedCashDestination
  const tracking=useContext(PocketBridgeTrackingContext)
  const valuation=usePocketSelectorValuation()
  const cash=p.cashFunding||tracking?.cashFunding
  const approvalLabel=stock?'Confirm funding':cash?'Confirm top-up':convert?'Confirm conversion':'Confirm bridge'
  const confirmingLabel=stock?'Confirming':cash?confirmingCashTopUp:convert?'Confirming conversion':'Confirming bridge'
  const needsWallet=tracking?.requiresWalletSession===true
  const canResume=tracking?.retryAvailable && (tracking.awaitingApproval || needsWallet)
  const progressText=stock?'Confirming':cash?confirmingCashTopUp:convert?'Converting':'Bridging'
  const trackedAction=tracking && (stock&&!canResume?<div className="pocket-bank-progress"><button disabled aria-busy="true" type="button" className="pocket-cta-primary w-full"><span>Confirming</span></button></div>:canResume
    ? <PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} status={tracking.busy?'pending':'idle'} disabled={!!tracking.busy} onConfirm={()=>tracking.retry?.()} labels={{idle:needsWallet&&!tracking.awaitingApproval?'Reconnect wallet':approvalLabel,pending:confirmingLabel}}/>
    : <p role="status" className="py-3 text-center text-sm text-gray-500">{tracking.message||progressText}</p>)
  // Quote invalidation during approval must not replace the active transaction CTA.
  const processing=p.processing||p.reviewBusy
  const [reviewOpen,setReviewOpen]=useState(false)
  const [awaitingReview,setAwaitingReview]=useState(false)
  const [closing,setClosing]=useState(false),[closeError,setCloseError]=useState('')
  const closeReview=async()=>{
    if(closing)return false
    if(tracking?.submitted&&tracking.dismiss){tracking.dismiss();return true}
    setClosing(true);setCloseError('')
    try{
      if(tracking?.cancel)await tracking.cancel()
      else if(processing&&p.onCancel)await p.onCancel()
      setReviewOpen(false);setAwaitingReview(false);return true
    }catch{setCloseError('Could not confirm cancellation. This transfer remains tracked.');return false}
    finally{setClosing(false)}
  }
  usePocketExchangeCancel(closeReview)
  const scope=p.source+':'+p.destination+':'+p.asset+':'+(p.destinationAsset||p.asset)
  const lastReview=useRef<{scope:string;amount:string;quote:PocketBridgeReview}|null>(null)
  if(p.quote)lastReview.current={scope,amount:p.amount,quote:{...p.quote}}
  const trackedAmount=tracking?.amount||p.amount
  const retainedReview=(tracking||processing||reviewOpen)&&lastReview.current?.scope===scope&&(!trackedAmount||lastReview.current.amount===trackedAmount)?lastReview.current:null
  const displayQuote=tracking?.quote||p.quote||retainedReview?.quote
  const displayAmount=trackedAmount||retainedReview?.amount||''
  const expired=usePocketQuoteExpired(p.quote?.expiresAt)
  useEffect(()=>{setReviewOpen(false);setAwaitingReview(false)},[p.source,p.destination,p.asset,p.destinationAsset,p.hidden])
  useEffect(()=>{setAwaitingReview(false)},[p.amount])
  useEffect(()=>{if(p.cancelled||tracking?.finished||tracking?.progressScreen)setReviewOpen(false)},[p.cancelled,tracking?.finished,tracking?.progressScreen])
  useEffect(()=>{if(!p.amount&&!p.disabled&&!p.quote&&!p.quoteLoading&&!tracking)setReviewOpen(false)},[p.amount,p.disabled,p.quote,p.quoteLoading,tracking])
  const exceedsBalance = p.balance != null && !p.balanceUnavailable && Number(p.amount) > Number(p.balance)
  const amountIssue=!tracking&&!processing?(exceedsBalance ? 'Insufficient funds.' : pocketBridgeAmountIssue(p.amountHint)||pocketBridgeAmountIssue(p.feedback)):null
  const action=processing?(p.children||<button type="button" disabled aria-busy="true" className="pocket-cta-primary w-full">{cash?confirmingCashTopUp:'Preparing bridge'}</button>):amountIssue?<button type="button" disabled className="pocket-cta-primary w-full">Continue</button>:p.children
  useEffect(()=>{if(awaitingReview&&!p.quoteLoading&&p.quote&&(!p.quote.expiresAt||p.quote.expiresAt>Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS)&&!amountIssue){setAwaitingReview(false);setReviewOpen(true)}},[awaitingReview,p.quote,p.quoteLoading,amountIssue])
  const openReview=()=>{if(amountIssue)return;if(tracking||processing){setReviewOpen(true);return}if(p.quote&&!p.quoteLoading&&(!p.quote.expiresAt||p.quote.expiresAt>Date.now()+POCKET_SWAP_REVIEW_WINDOW_MS)){setReviewOpen(true);return}setAwaitingReview(true);if(!p.quoteLoading)void p.onRefresh?.()}

  const disabled=p.disabled||!!tracking||!!processing
  const missingQuote=!p.quote&&!tracking&&!processing

  const waitingForQuote=missingQuote&&Number(p.amount)>0&&!!p.quoteLoading
  const estimateFailed=p.routeUnavailable===true||Boolean(p.feedback)
  const waitingForEstimate=missingQuote&&Number(p.amount)>0&&(p.quoteLoading)
  if(p.hidden)return null
  const sourceAsset=p.asset==='USDT'&&p.source==='xlayer'?'USDT0':p.asset
  const destinationAsset=p.destinationAsset||(p.asset==='USDT'&&['xlayer','arbitrum'].includes(p.destination)?'USDT0':p.asset)
  const review=(value:string,symbol=sourceAsset)=>formatPocketAssetAmount(value,symbol)
  const amountDisplay=(value:string|number)=>formatPocketAssetAmount(value,sourceAsset)
  const availableEquivalent=p.balance==null||p.balanceUnavailable?undefined:valuation?.(p.source,p.asset,p.balance,undefined,true)
  const inputUsd=valuation?.(tracking?.source||p.source,p.asset,displayAmount||'0',undefined,true)
  const outputSymbol=p.destinationAsset||p.asset
  const outputUsd=displayQuote?.receiveUsdValue!=null?(valuation?.(tracking?.destination||p.destination,outputSymbol,displayQuote.receive,displayQuote.receiveUsdValue,true)??(!valuation?selectorFiatEstimate(Number(displayQuote.receiveUsdValue),'USDC'):undefined)):displayQuote&&['USDC','USDT'].includes(outputSymbol)?(valuation?valuation(tracking?.destination||p.destination,outputSymbol,displayQuote.receive,Number(displayQuote.receive),true):selectorFiatEstimate(Number(displayQuote.receive),'USDC')):valuation?.(tracking?.destination||p.destination,outputSymbol,displayQuote?.receive??(Number(displayAmount)>0?null:'0'),undefined,true)
  const valued=(value:string,symbol=sourceAsset,fee=false)=>{if(stock)return <WorldReceiptUnits amount={value} symbol={symbol} fee={fee}/>;const estimate=valuation?.(tracking?.source||p.source,symbol,value,undefined,true);return <><span><MoneyAmount currency={symbol} amount={review(value,symbol)}/></span>{estimate&&<span className="mt-1 block text-xs font-normal tabular-nums text-gray-500 dark:text-gray-400">{estimate}</span>}</>}
  // Old saved reviews can lack the combined display field. The Base USDC route
  // denominates provider USD costs in the same currency as the source amount.
  const quotedFee=displayQuote?.combinedFee??(displayQuote?.providerFee&&(!displayQuote.providerFeeUsd||sourceAsset==='USDC')
    ?String(Number(displayQuote.fee)+Number(displayQuote.providerFee)+(displayQuote.providerFeeUsd||0)):displayQuote?.fee)
  const confirmationRows:Array<[string,ReactNode]>=[[(cash||p.fixedCashDestination)?'Top up with':'Paid with',valued(displayAmount)],['From',p.sources.find(n=>n.value===(tracking?.source||p.source))?.label||p.source],['To',stock?'X Layer':p.destinations.find(n=>n.value===(tracking?.destination||p.destination))?.label||p.destination]]
  if(displayQuote){
    const debit=(amount:string,fee=false)=>displayQuote.nativeFee&&displayQuote.nativeFeeAsset
      ? <div className="space-y-1 text-right">{valued(amount,sourceAsset,fee)}{valued(displayQuote.nativeFee,displayQuote.nativeFeeAsset,true)}</div>
      : valued(amount,sourceAsset,fee)
    confirmationRows.push(['Fee',debit(quotedFee??displayQuote.fee,true)])
    if(displayQuote.total)confirmationRows.push(['Total',debit(displayQuote.total)])
  }else if(tracking&&!stock)confirmationRows.push(['Fee','Unavailable'],['Total','Unavailable'])
  const ReviewSheet=stock?PocketStockFundingReview:PocketSwapConfirmationSheet
  const keypad=<PocketAmountKeypad decimals={p.decimals} value={p.amount} onChange={p.onAmount} disabled={disabled||reviewOpen} presets={{disabled:disabled||p.balance==null||Number(p.balance)<=0||p.balanceUnavailable===true,maxDisabled:p.maxDisabled,busy:!!p.maxLoading,error:'',clearError:()=>{},select:percent=>percent===100?p.onMax():p.onAmount(pocketPercentage(p.balance!,p.decimals??6,percent))}}/>
  const fields:PocketBridgeFieldState={availableEquivalent,inputLoading:!!p.maxLoading,amount:displayAmount,inputUsd,outputUsd,output:displayQuote?(formatPocketAssetAmount(displayQuote.receive,destinationAsset)):tracking?.amount&&!p.destinationAsset?formatPocketDisplayAmount(tracking.amount):undefined,loading:!!(!tracking&&!processing&&!amountIssue&&(p.quoteLoading||waitingForEstimate)),outputUnavailable:Number(p.amount)>0&&missingQuote&&estimateFailed&&!waitingForEstimate,disabled:!!(disabled||reviewOpen)}
  const picker=consolidated?{
    symbol:(side:SwapSide)=>side==='from'?sourceAsset:destinationAsset,
    network:(side:SwapSide)=>side==='from'?p.source:p.destination,
    choices:(side:SwapSide)=>(side==='from'?p.sources:p.destinations).map(option=>({
      network:option.value,symbol:side==='from'?sourceAsset:destinationAsset,label:option.label,
      disabled:option.disabled||option.value===(side==='from'?p.destination:p.source)
    })),
    change:(side:SwapSide,network:string)=>(side==='from'?p.onSource:p.onDestination)(network)
  }:null
  return <section hidden={p.hidden} className={"pocket-keypad-layout"+(p.fixedLayout?" pocket-bridge-fixed":"")+(p.compact?" pocket-earn-keypad":"")}><div className="pocket-keypad-fields space-y-3">
    {!consolidated&&p.uniformAssetFields&&!p.renderFields&&<div className="grid grid-cols-2 gap-4 pb-2">{(['source','destination'] as const).map(side=><div key={side} className="min-w-0 space-y-1"><p className="text-xs text-gray-500 dark:text-gray-400">{side==='source'?'From network':'To network'}</p><PocketSelect assetStyle ariaLabel={side==='source'?'Source bridge network':'Destination bridge network'} disabled={fields.disabled} showNetworkBalances={false} value={tracking?.[side]||p[side]} options={sortPocketNetworks(side==='source'?p.sources:p.destinations,o=>o.value).map(o=>({...o,disabled:o.disabled||o.value===(side==='source'?p.destination:p.source)}))} onChange={side==='source'?p.onSource:p.onDestination}/></div>)}</div>}
    {p.renderFields?p.renderFields(fields):<SwapPickerContext.Provider value={picker}><PocketExchangeLayout hideOutputAsset={consolidated} cashUsd={p.fixedCashDestination?(displayQuote?Number(displayQuote.receive):Number(displayAmount)>0?null:0):undefined} availableEquivalent={availableEquivalent} inputUsd={inputUsd} outputUsd={outputUsd} decimals={p.decimals} reverseLabel="Switch bridge tokens"
      source={consolidated||p.uniformAssetFields?<PocketSelect assetStyle presentation="sheet" ariaLabel="Source bridge token" value={sourceAsset} disabled={fields.disabled} showNetworkBalances={false} options={[{value:sourceAsset,label:sourceAsset,holding:{network:tracking?.source||p.source,asset:sourceAsset,quantity:p.balanceUnavailable?null:p.balance??null}}]} onChange={()=>{}}/>:<PocketSelect buttonClassName="border-0 bg-gray-50 dark:bg-[#181818]" disabled={disabled||reviewOpen} showNetworkBalances={false} value={tracking?.source||p.source} options={sortPocketNetworks(p.sources,o=>o.value)} onChange={p.onSource} ariaLabel="Select source network"/>}
      destination={p.fixedCashDestination?<div className="flex min-h-11 items-center gap-2 rounded-xl bg-gray-50 px-3 py-2 text-sm font-semibold dark:bg-[#181818]"><Wallet aria-hidden="true" className="h-5 w-5 shrink-0"/><span>Cash balance</span></div>:consolidated||p.uniformAssetFields?<PocketSelect assetStyle presentation="sheet" ariaLabel="Destination bridge token" value={destinationAsset} disabled={fields.disabled} showNetworkBalances={false} options={[{value:destinationAsset,label:destinationAsset,holding:{network:tracking?.destination||p.destination,asset:destinationAsset,quantity:p.destinationBalance??null}}]} onChange={()=>{}}/>:<PocketSelect buttonClassName="border-0 bg-gray-50 dark:bg-[#181818]" disabled={disabled||reviewOpen} showNetworkBalances={false} value={tracking?.destination||p.destination} options={sortPocketNetworks(p.destinations,o=>o.value)} onChange={p.onDestination} ariaLabel="Select destination network"/>}
      availableLabel={p.balanceUnavailable?'Balance':undefined} available={p.balanceUnavailable?<PocketBalanceRefresh lastKnown={p.displayBalance!=null?formatPocketDisplayAmount(p.displayBalance)+' '+sourceAsset:undefined} loading={p.balanceLoading} failed={p.balanceFailed}/>:p.balance===undefined?<PocketAmountShimmer label="Loading available balance"/>:<MoneyAmount currency={sourceAsset} amount={formatPocketDisplayAmount(p.balance)}/>}
      inputLoading={p.maxLoading} amount={displayAmount} amountLabel={sourceAsset+' bridge amount'} onAmount={p.onAmount} disabled={disabled||reviewOpen} onMax={undefined} maxDisabled={p.maxDisabled}
      output={displayQuote?formatPocketDisplayAmount(displayQuote.receive):tracking?.amount?formatPocketDisplayAmount(tracking.amount):undefined} outputAsset={destinationAsset} loading={!tracking&&!processing&&!amountIssue&&(p.quoteLoading||waitingForEstimate)} outputUnavailable={Number(p.amount)>0&&missingQuote&&estimateFailed&&!waitingForEstimate}
    /></SwapPickerContext.Provider>}

    {displayQuote&&!p.hideQuoteDetails&&!p.reviewSheet&&<div className="space-y-1 text-xs">
      {displayQuote.minimumReceive&&<div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">Minimum received</span><b>{review(displayQuote.minimumReceive,destinationAsset)} {destinationAsset}</b></div>}
      <div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">Fee</span><b>{review(quotedFee??displayQuote.fee)} {sourceAsset}{displayQuote.nativeFee&&displayQuote.nativeFeeAsset&&<> + {review(displayQuote.nativeFee,displayQuote.nativeFeeAsset)} {displayQuote.nativeFeeAsset}</>}</b></div>
      {displayQuote.total&&<div className="flex justify-between"><span className="text-gray-500 dark:text-gray-400">Total</span><b>{review(displayQuote.total)} {sourceAsset}</b></div>}
    </div>}
    </div><div className="pocket-keypad-dock space-y-2">{stock&&keypad}{p.reviewSheet&&!reviewOpen&&<PocketActionFeedback centered message={closeError||amountIssue||p.amountHint||p.feedback}/>} {p.reviewSheet&&tracking&&!tracking.finished&&!canResume?trackedAction:p.reviewSheet?<button type="button" aria-busy={stock&&awaitingReview&&p.quoteLoading} className={stock?"pocket-cta-primary pocket-bank-progress w-full":"pocket-cta-primary w-full"} disabled={!!(stock&&awaitingReview&&p.quoteLoading)||tracking?.finished||Boolean(amountIssue)||p.routeUnavailable===true||reviewOpen||(!tracking&&!processing&&(p.disabled||p.reviewDisabled||!Number(p.amount)))} onClick={openReview}>{stock?<span>Continue</span>:tracking?.finished?'Continue':tracking?(needsWallet&&!tracking.awaitingApproval?'Reconnect wallet':approvalLabel):processing?confirmingLabel:awaitingReview&&p.quoteLoading?'Updating':'Continue'}</button>:tracking?<><PocketActionFeedback centered message={closeError||tracking.error||tracking.message}/>{trackedAction}</>:<><PocketActionFeedback centered message={closeError||amountIssue||p.amountHint||p.feedback}/>{stock?<div className="pocket-bank-progress">{action}</div>:action}</>}{!stock&&keypad}</div>
    {p.reviewSheet&&reviewOpen&&!tracking?.finished&&!tracking?.progressScreen&&<ReviewSheet conversionTerms={!convert||cash||tracking||processing?undefined:displayQuote?JSON.stringify([scope,p.amount,displayQuote.receive,displayQuote.minimumReceive,displayQuote.fee,displayQuote.combinedFee,displayQuote.providerFee,displayQuote.nativeFee,displayQuote.nativeFeeAsset,displayQuote.estimatedFeeCelo,displayQuote.walletGas,quotedFee,displayQuote.total]):''} title={stock?"Confirm funding":cash?"Confirm top-up":convert?"Confirm conversion":"Confirm bridge"} busy={closing||p.reviewBusy===true||tracking?.busy===true||!!(stock&&tracking&&!canResume)} onClose={()=>void closeReview()}>
      {missingQuote&&!displayQuote&&<div className="min-h-[240px] pb-4" aria-busy={waitingForQuote}>
        {waitingForQuote?<><div className="mb-6 flex h-12 items-center justify-center"><PocketAmountShimmer label="Updating receiving amount"/></div><PocketQuoteSkeleton label="Updating bridge details"/></>:<div className="space-y-4 pt-4 text-sm"><div className="flex justify-between"><span className="text-gray-500">{cash||p.fixedCashDestination?'Top up with':'Paid with'}</span><span>{amountDisplay(p.amount)} {sourceAsset}</span></div><div className="flex justify-between"><span className="text-gray-500">From</span><span>{p.sources.find(n=>n.value===p.source)?.label||p.source}</span></div><div className="flex justify-between"><span className="text-gray-500">To</span><span>{p.destinations.find(n=>n.value===p.destination)?.label||p.destination}</span></div></div>}
      </div>}
      {(displayQuote||tracking)&&<PocketConfirmationDetails amountContent={stock&&displayQuote?<WorldReceiptUnits symbol="USDC" amount={displayQuote.receive}/>:undefined} equivalentContent={stock?<p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Estimated Stock Cash</p>:undefined} conversionAsset={convert&&!cash?destinationAsset:undefined} preferEquivalent equivalent={displayQuote?valuation?.(tracking?.destination||p.destination,outputSymbol,displayQuote.receive,displayQuote.receiveUsdValue,true):undefined} amount={(displayQuote?formatPocketAssetAmount(displayQuote.receive,destinationAsset):p.destinationAsset?'\u2014':formatPocketAssetAmount(displayAmount,destinationAsset))+' '+destinationAsset} amountLoading={(!displayQuote&&!!tracking&&!!p.destinationAsset)||(!tracking&&!processing&&p.quoteLoading&&(!stock||!displayQuote))} rows={confirmationRows}/>}
      {!tracking&&!processing&&displayQuote?.highNetworkFee&&!amountIssue&&<p className="mb-2 text-center text-xs text-gray-500 dark:text-gray-400">Network fees are currently high.</p>}
      {tracking?<><PocketActionFeedback centered message={closeError||tracking.error||tracking.message}/>{trackedAction}</>:<>{!processing&&(expired||!p.quote)&&p.onRefresh?<><PocketActionFeedback centered message={closeError||amountIssue||p.feedback||p.amountHint}/>{convert&&!cash?<ConversionRefreshButton busy={Boolean(p.quoteLoading||waitingForQuote)} disabled={Boolean(amountIssue)||p.reviewBusy} refresh={openReview}/>:(<button type="button" className="pocket-cta-primary w-full" disabled={Boolean(amountIssue)||p.quoteLoading||p.reviewBusy||waitingForQuote} onClick={openReview} aria-busy={stock&&Boolean(p.quoteLoading||waitingForQuote)}>{stock?<span>Confirm funding</span>:p.quoteLoading||waitingForQuote?'Updating':'Continue'}</button>)}</>:<><PocketActionFeedback centered message={closeError||amountIssue||p.amountHint||p.feedback}/>{action}</>}</>}
    </ReviewSheet>}
  </section>
}
