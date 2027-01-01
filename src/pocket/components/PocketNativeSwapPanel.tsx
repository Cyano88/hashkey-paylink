import {approvePocketSigningRetry} from '../lib/pocketPaymentApproval'
import {belowSwapMinimum,SWAP_MINIMUM_MESSAGE} from '../lib/pocketSwapMinimum'
import {Fragment} from 'react'
import usePocketCashReviewFiat from '../hooks/usePocketCashReviewFiat'
import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {pocketCashAmountIssue} from '../lib/pocketCashAmountIssue'
import {POCKET_CNGN} from '../lib/pocketCngn'
import {beginPocketOperation,endPocketOperation,trackPocketOperation} from '../lib/pocketOperationRecovery'
import {cacheConfirmedPocketActivity} from '../lib/pocketActivityCache'
import {pocketSwapResultActivity} from '../lib/pocketSwapResultActivity'
import PocketBalanceRefresh from './PocketBalanceRefresh'
import {reconcileRestoredSwap} from '../lib/pocketRestoredSwap'
import {activePocketEvmSession} from '../controllers/usePocketWalletController'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import {isCashInputAsset,type CashInputAsset} from '../lib/pocketCashAssets'
import {POCKET_BRIDGE_QUOTE_DEBOUNCE_MS} from '../lib/pocketBridgeQuoteTiming'
import {usePocketExchangeCancel} from './PocketExchangeCancelContext'
import {POCKET_SWAP_REVIEW_WINDOW_MS} from '../lib/pocketSwapReviewWindow'
import PocketActionFeedback from './PocketActionFeedback'
import usePocketAmountPresets from '../hooks/usePocketAmountPresets'
import {pocketBalanceUnits,pocketMaximum,pocketPercentage} from '../lib/pocketAmountPresets'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {bscSwapActivity} from '../lib/pocketBscActivity'
import {POCKET_BRIDGE_PENDING_DELAY_MS} from './PocketBridgeTrackingContext'
import {formatPocketQuoteAmount} from '../lib/pocketQuoteAmount'
import {pocketPricingMessage} from '../lib/pocketPricingMessage'
import PocketSwapPaidWith from './PocketSwapPaidWith'
import PocketCashReviewAmount from './PocketCashReviewAmount'
import usePocketSwapFiat from '../hooks/usePocketSwapFiat'
import {formatPocketSwapAmount} from '../lib/pocketSwapDisplay'
import {isPocketQuoteRejection} from '../lib/pocketQuoteRejection'
import {executeCircleNativeSolanaChallenge,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {useCallback,useEffect,useRef,useState} from 'react'
import {formatUnits,parseUnits} from 'viem'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import {nativeSwapAssets,type NativeSwapAsset,type NativeSwapNetwork} from '../lib/pocketNativeSwap'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketExchangeLayout from './PocketExchangeLayout'
import PocketAmountKeypad from './PocketAmountKeypad'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketSelect from './PocketSelect'
import { ConversionRefreshButton } from './PocketConversionReview'
import PocketSwapConfirmationSheet from './PocketSwapConfirmationSheet'
import PocketConfirmationDetails from './PocketConfirmationDetails'
import PocketSlideAction from './PocketSlideAction'
import PocketExchangeProgressSheet from './PocketExchangeProgressSheet'
import {PocketRecoverySchedule} from '../lib/pocketRecoverySchedule'
import {cashConversionActivity,cashConversionStorageKey} from '../lib/pocketCashConversion'

export type NativeEvmSwapNetwork='ethereum'|'base'|'arbitrum'|'polygon'
export type Quote={purpose?:'cash';id:string;network:NativeSwapNetwork|'bsc';walletAddress:string;tokenIn:NativeSwapAsset;tokenOut:NativeSwapAsset;amount:string;inputUsdPrice?:number;outputUsdPrice?:number;expectedOut:string;minimumOut:string;fee:string;feeAsset:string;feeFromOutput:boolean;feeIncludedInInput?:boolean;rent?:string;positiveSlippageFee?:{capPercent:number};providerPriceImprovementFee?:boolean;expiresAt:number}
export type Prepared={quote:Quote;quoteToken:string;challengeId?:string;approvalFinished?:boolean;startedAt?:number;sufficientBalance?:boolean}
export type Result={status:'completed'|'failed';txHash?:string;amountOut?:string;fee?:string;feeAsset?:string}
export type NativeSwapAdapter={assets:NativeSwapAsset[];identity():Promise<string>;request(body?:Record<string,unknown>,approval?:string):Promise<any>;execute(value:Prepared,approval:string,onDispatch:()=>void):Promise<any>}
type Props={baseFundingAsset?:string;baseCngnUnavailable?:boolean;baseFundingOptions?:string[];baseFundingHolding?(symbol:string):Pick<import('./PocketSelectorBalance').PocketSelectorHolding,'quantity'|'valueUsd'|'loading'|'unavailable'>;onBaseFundingAsset?(asset:string):void;displayBalances?:Record<string,number|null>;balanceLoading?:boolean;balanceFailed?:boolean;initialOutputAsset?:string;initialInputAsset?:string;onInputAssetChange?(asset:string):void;adapter?:NativeSwapAdapter;cashConversion?:boolean;cashAsset?:CashInputAsset;fundingBridge?:string;initialAmount?:string;onCashDone?(status:'completed'|'failed'):void;onCashCancel?():void;onPendingChange?(pending:boolean):void;owner:string;network:NativeSwapNetwork|'bsc';balances:Record<string,number|null>;getAccessToken():Promise<string|null>;getSession?():Promise<CircleEvmEmailSession|SolanaEmailSession>;onBusyChange(busy:boolean):void;refresh():Promise<unknown>}
const labels={ethereum:'Ethereum',base:'Base',arbitrum:'Arbitrum',polygon:'Polygon',solana:'Solana',bsc:'BNB Chain'}

export default function PocketNativeSwapPanel(p:Props){
 const fiat=usePocketSwapFiat(true)
 const reviewFiat=usePocketSwapFiat(true)
 const cash=p.cashConversion===true&&p.network==='base'
 const baseFunding=p.network==='base'&&!!p.baseFundingAsset
 const cashView=cash||baseFunding
 const assets=p.adapter?.assets||nativeSwapAssets(p.network as NativeSwapNetwork).filter(asset=>pocketBaseEurcEnabled||asset.symbol!=='EURC'),native=assets[0]
 if(baseFunding&&!assets.some(a=>a.symbol==='cNGN'))assets.push(POCKET_CNGN.base)
 const [from,setFrom]=useState(cash?(p.cashAsset||'USDT'):(p.baseFundingAsset||assets.find(a=>a.symbol===p.initialInputAsset)?.symbol||native.symbol)),[to,setTo]=useState(assets.find(a=>a.symbol!==from&&a.symbol===p.initialOutputAsset)?.symbol??(from==='USDC'?assets.find(a=>a.symbol!=='USDC')!.symbol:'USDC')),[amount,setAmount]=useState(p.initialAmount||'')
 useEffect(()=>{p.onInputAssetChange?.(from)},[from,p.onInputAssetChange])
 const [review,setReview]=useState<Prepared|null>(null),[pending,setPending]=useState<Prepared|null>(null),[result,setResult]=useState<Result|null>(null)
 const [busy,setBusy]=useState(false),[approvalBusy,setApprovalBusy]=useState(false),[loading,setLoading]=useState(true),[enabled,setEnabled]=useState(false),[availabilityKnown,setAvailabilityKnown]=useState(false),[error,setError]=useState(''),[now,setNow]=useState(Date.now())
 const session=useRef<CircleEvmEmailSession|SolanaEmailSession|null>(null),locked=useRef(false),mounted=useRef(true)
 const [pendingStatus,setPendingStatus]=useState('pending'),[pendingSheetDismissed,setPendingSheetDismissed]=useState(false)
 const [refreshingQuote,setRefreshingQuote]=useState(false)
 const [reviewNotice,setReviewNotice]=useState('')
 const [quoteErrorOpen,setQuoteErrorOpen]=useState(false)
 const [preview,setPreview]=useState<({key:string}&Prepared)|null>(null)
 const [previewFailure,setPreviewFailure]=useState('')
 const [previewMessage,setPreviewMessage]=useState('')
 const [returningToReview,setReturningToReview]=useState(false)
 const cashReviewClosed=useRef(false)
 const dismissedCashApproval=useRef<string|null>(null)
 const statusGeneration=useRef(0)
 const recoverySchedule=useRef(new PocketRecoverySchedule())
 const refreshAttempt=useRef<number|null>(null),activeReview=useRef(review);activeReview.current=review
 const storageKey=cash?cashConversionStorageKey(p.owner)+(p.fundingBridge?':'+p.fundingBridge:''):'pocket:native-swap:'+p.owner+':'+p.network
 const input=assets.find(a=>a.symbol===from)!,output=assets.find(a=>a.symbol===to)!
 const accessTokenReader=useRef(p.getAccessToken);accessTokenReader.current=p.getAccessToken
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const stateCallbacks=useRef({busy:p.onBusyChange,pending:p.onPendingChange});stateCallbacks.current={busy:p.onBusyChange,pending:p.onPendingChange}
 useEffect(()=>{stateCallbacks.current.busy(busy||approvalBusy)},[busy,approvalBusy])
 useEffect(()=>{stateCallbacks.current.pending?.(loading||busy||approvalBusy||Boolean(pending))},[loading,busy,approvalBusy,pending])
 useEffect(()=>()=>{stateCallbacks.current.busy(false);stateCallbacks.current.pending?.(false)},[])
 useEffect(()=>{if(!review&&!pending)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[review,pending])
 const adapter=useRef(p.adapter);adapter.current=p.adapter
 const api=useCallback(async(body?:Record<string,unknown>,approval?:string)=>{
  if(adapter.current)return adapter.current.request(body,approval)
  const token=await accessTokenReader.current();if(!token)throw Error('Sign in to continue.')
  const cashEstimate=baseFunding&&cash&&body?.action==='preview'
  const response=await fetch(pocketApiUrl((cash&&!cashEstimate?'/api/pocket/cash-conversion':p.network==='solana'?'/api/pocket/native-solana-swap':'/api/pocket/native-evm-swap')+(!body?'?network='+p.network+(cash?'&includeEurc=1':'')+(p.fundingBridge?'&fundingBridge='+encodeURIComponent(p.fundingBridge):''):'')),{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{}),...(approval?{'x-pocket-payment-approval':approval}:{})},...(body?{body:JSON.stringify(baseFunding&&!cash&&body.action==='quote'?{...body,purpose:'cash'}:body)}:{}),cache:'no-store',signal:AbortSignal.timeout(30000)}).catch(()=>{throw Error(body?.action==='quote'?'Price temporarily unavailable.':'Connection interrupted. Try again.')})
  if(!body&&response.status===404)return {ok:true,enabled:false,pending:[]}
  const unavailable=body?.action==='quote'?'Price temporarily unavailable.':'Swap temporarily unavailable. Try again.'
  const data=await response.json().catch(()=>{throw Error(unavailable)});if(!response.ok||!data.ok)throw Object.assign(Error(response.status===404?'Swaps on this network are not available yet.':response.status===429?'Please wait a moment before retrying.':baseFunding&&body?.action==='quote'&&/^No executable quote is available for this pair and amount\b/i.test(String(data.error))?'This amount is unavailable for this pair.':response.status>=500?unavailable:typeof data.error==='string'?data.error:unavailable),{status:response.status,retryAfter:response.status===429?Number(response.headers.get('Retry-After'))||60:0})
  return data
 },[p.network,cash,p.fundingBridge,baseFunding])
 useEffect(()=>{
  if(cash||!pending?.approvalFinished||p.adapter)return
  const id=pending.quote.id
  beginPocketOperation(p.owner,id)
  return ()=>{endPocketOperation(p.owner,id)}
 },[cash,p.owner,p.adapter,pending?.approvalFinished,pending?.quote.id])
 function save(value:Prepared){value={...value,startedAt:value.startedAt||Date.now()};localStorage.setItem(storageKey,JSON.stringify(value));if(!cash&&!p.adapter&&value.approvalFinished)trackPocketOperation(p.owner,'swap',{...value,approvalCompleted:true},'processing');if(mounted.current)setPending(value)}
 async function restore(value:Prepared){
  if(cash&&(!isCashInputAsset(value.quote.tokenIn?.symbol)||value.quote.tokenOut?.symbol!=='USDC'))throw Error('Cash funding details could not be restored.')
  if(baseFunding&&(value.quote.tokenIn.symbol!==p.baseFundingAsset||value.quote.tokenOut.symbol!=='USDC'||!cash&&value.quote.purpose!=='cash'))return
  if(value.quote.network!==p.network||!assets.some(a=>a.symbol===value.quote.tokenIn?.symbol)||!assets.some(a=>a.symbol===value.quote.tokenOut?.symbol))return
  let restored=value
  try{const cached=JSON.parse(localStorage.getItem(storageKey)||'null');if(cached?.quoteToken===value.quoteToken)restored={...value,startedAt:cached.startedAt,...(cached.approvalFinished?{approvalFinished:true}:{})}}catch{}
  if(!cash){
   // Restore tracking, not the old form. Never open authentication or approval.
   const existing=p.network==='solana'||p.network==='bsc'?null:activePocketEvmSession(p.owner,p.network,value.quote.walletAddress)
   try{
    const outcome=await reconcileRestoredSwap(restored,body=>api({...body,...(existing?{circleUserToken:existing.userToken}:{})}))
    if(!mounted.current)return
    if(outcome.forget){
     const cached=JSON.parse(localStorage.getItem(storageKey)||'null')
     if(cached?.quoteToken===restored.quoteToken)localStorage.removeItem(storageKey)
     void p.refresh().catch(()=>{})
    }
   }catch{/* Keep uncertain execution tracked by server Activity. */}
   return
  }
  setFrom(value.quote.tokenIn.symbol);setTo(value.quote.tokenOut.symbol);setAmount(value.quote.amount);save(restored)
 }
 const load=useCallback(async()=>{
  setLoading(true);setAvailabilityKnown(false);setEnabled(false);setError('')
  try{const data=await api();if(!mounted.current)return;setEnabled(data.enabled===true);setAvailabilityKnown(true)
   const recovered=data.pending?.find((item:Prepared)=>item.quote.network===p.network)
   if(recovered)await restore(recovered)
   else{try{const cached=JSON.parse(localStorage.getItem(storageKey)||'null');if(cached?.quote?.network===p.network&&cached?.quoteToken)await restore(cached)}catch{}}
  }catch(e){if(mounted.current)setError((e as Error).message)}finally{if(mounted.current)setLoading(false)}
 },[api,p.network,storageKey])
 useEffect(()=>{void load()},[load])
 const availabilityRetries=useRef(0)
 useEffect(()=>{
  if(availabilityKnown){availabilityRetries.current=0;return}
  if(loading||busy||approvalBusy||pending)return
  const timer=setTimeout(()=>{if(document.visibilityState==='visible')void load()},Math.min(60000,5000*2**Math.min(availabilityRetries.current++,4)))
  const visible=()=>{if(document.visibilityState==='visible'){clearTimeout(timer);void load()}}
  document.addEventListener('visibilitychange',visible)
  return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',visible)}
 },[availabilityKnown,loading,busy,approvalBusy,pending,load])
 async function getSession(){
  if(session.current)return session.current
  if(!p.getSession)throw Error('Reconnect your wallet.')
  const current=await p.getSession();if(p.network==='solana'?current.wallet.blockchain!=='SOL':!('chain'in current)||current.chain!==p.network)throw Error('Reconnect your '+labels[p.network]+' wallet.')
  session.current=current;return current
 }
 function applyStatus(value:Prepared,data:any){
  if(!mounted.current)return
  if(data.txHash||['completed','failed'].includes(data.status))setReturningToReview(false)
  // A status poll cannot resolve a wallet approval that has not finished.
  setError(previous=>data.status==='awaiting_approval'&&!value.approvalFinished&&/approval.*(?:stopped responding|did not finish|could not open|has not completed)|connection lost during approval/i.test(previous)?previous:'')
  setPendingStatus(data.status==='awaiting_approval'&&value.approvalFinished?'pending':data.status)
  if(data.status==='completed'||data.status==='failed'){
   if(!cash&&!p.adapter&&value.approvalFinished)trackPocketOperation(p.owner,'swap',{...value,approvalCompleted:true,amountOut:data.amountOut,txHash:data.txHash},data.status)
   if(!cash&&data.txHash)cacheConfirmedPocketActivity(p.owner,pocketSwapResultActivity({purpose:value.quote.purpose,network:p.network,id:value.quote.id,wallet:value.quote.walletAddress,from:value.quote.tokenIn.symbol,to:value.quote.tokenOut.symbol,amount:value.quote.amount,amountOut:data.amountOut,txHash:data.txHash,status:data.status,fee:data.fee,feeAsset:data.feeAsset,createdAt:value.startedAt||Date.now()}))
   if(!cash)localStorage.removeItem(storageKey);setReview(null);setResult({status:data.status,txHash:data.txHash,amountOut:data.amountOut,fee:data.fee,feeAsset:data.feeAsset});setError('');void p.refresh().catch(()=>{})
  }else if(data.status==='not_submitted'){
   if(dismissedCashApproval.current===value.quote.id){finishCashDismissal(value);return}
   localStorage.removeItem(storageKey);setPending(null);setReview({...value,quote:{...value.quote,expiresAt:0}});setPendingSheetDismissed(false);setNow(Date.now());setPreview(null);setPreviewFailure('');setReviewNotice('No swap was sent. Continue to review.');setError('')
  }else if(data.challengeId&&data.challengeId!==value.challengeId)save({...value,challengeId:data.challengeId})
 }
 async function status(value:Prepared){
  const generation=statusGeneration.current
  const data=await api({action:'status',quoteToken:value.quoteToken,...(session.current?{circleUserToken:session.current.userToken}:{})});if(generation===statusGeneration.current)applyStatus(value,data);return data
 }
 function clearCancelled(){
  statusGeneration.current++;p.onCashCancel?.()
  localStorage.removeItem(storageKey);setPending(null);setReview(null);setAmount('');setPreview(null);setPreviewFailure('');setPreviewMessage('');setReviewNotice('');setError('');setPendingSheetDismissed(false)
 }
 function finishCashDismissal(value:Prepared){
  statusGeneration.current++
  localStorage.removeItem(storageKey)
  if(!mounted.current)return
  setPending(null);setReturningToReview(false);setPendingSheetDismissed(false)
  setReview(cashReviewClosed.current?null:{...value,quote:{...value.quote,expiresAt:0}})
  setNow(Date.now());setReviewNotice('');setError('');setPreview(null);setPreviewFailure('')
 }
 async function cancelPending(value:Prepared){
  if(value.approvalFinished)return false
  const current=!p.adapter&&p.network!=='solana'?await getSession():null
  const data=await api({action:'cancel',quoteToken:value.quoteToken,...(current?{circleUserToken:current.userToken}:{})})
  if(!data.txHash&&['cancelled','not_submitted'].includes(data.status)){if(dismissedCashApproval.current===value.quote.id)finishCashDismissal(value);else clearCancelled();return true}
  applyStatus(value,data);return false
 }
 async function handleApprovalDismissed(value:Prepared){
  if(cashView){dismissedCashApproval.current=value.quote.id;cashReviewClosed.current=true;setReturningToReview(true);setPendingSheetDismissed(true);setReview(null)}
  try{
   if(!await cancelPending(value)&&mounted.current)setError(cashView?'Checking top-up status.':'Your swap is still being checked.')
  }catch{
   if(mounted.current)setError(cashView?'Checking top-up status.':'Could not confirm cancellation. This swap remains tracked.')
  }
 }
 function dismissSubmitted(){
  if(cash){setPendingSheetDismissed(true);return}
  // Keep the saved request and server journal; release only this screen's draft.
  statusGeneration.current++;setPending(null);setReview(null);setResult(null);setAmount('');setPreview(null);setPreviewFailure('');setPreviewMessage('');setReviewNotice('');setError('');setPendingSheetDismissed(false)
 }
 async function closeReview(){
  if(baseFunding&&(returningToReview||!pending&&!busy&&!approvalBusy)){
   cashReviewClosed.current=true;setReview(null);setReviewNotice('');setError('')
   if(pending)setPendingSheetDismissed(true)
   return true
  }
  if(busy||approvalBusy)return false
  if(!pending){clearCancelled();return true}
  if(pending.approvalFinished){dismissSubmitted();return true}
  setBusy(true)
  try{if(!await cancelPending(pending))dismissSubmitted();return true}
  catch{setError('Could not confirm cancellation. This swap remains tracked.');return false}
  finally{setBusy(false)}
 }
 usePocketExchangeCancel(closeReview)
 const poll=useRef(async()=>{})
 poll.current=async()=>{if(!pending||result||locked.current||document.visibilityState==='hidden'||!recoverySchedule.current.ready(pending.quote.id))return;locked.current=true;try{const data=await status(pending);recoverySchedule.current.success(pending.quote.id,data.status+':'+(data.txHash||''),data.status==='awaiting_approval'&&!pending.approvalFinished,Date.now(),Date.now()-(pending.startedAt||0)<120_000,true)}catch(e){recoverySchedule.current.failure(pending.quote.id,(e as {retryAfter?:number}).retryAfter);if(mounted.current)setError((e as Error).message)}finally{locked.current=false}}
 // Background recovery never opens authentication and never creates another challenge.
 useEffect(()=>{if(!pending||result)return;void poll.current();const timer=setInterval(()=>void poll.current(),4000);const resume=()=>{if(document.visibilityState==='visible'){recoverySchedule.current.resume();void poll.current()}};window.addEventListener('focus',resume);window.addEventListener('online',resume);document.addEventListener('visibilitychange',resume);return()=>{clearInterval(timer);window.removeEventListener('focus',resume);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume)}},[pending,result])
 async function readQuote(quoteAmount=amount){
   if(p.adapter){
    const wallet=await p.adapter.identity(),data=await api({action:'quote',from,to,amount:quoteAmount})
    if(data.quote?.network!==p.network||data.quote?.walletAddress?.toLowerCase()!==wallet.toLowerCase()||data.quote?.tokenIn?.symbol!==from||data.quote?.tokenOut?.symbol!==to)throw Error('Your wallet changed. Review this swap again.')
    return data as Prepared
   }
   const current=await getSession();const data=await api({action:'quote',network:p.network,from,to,amount:quoteAmount,...(p.fundingBridge?{fundingBridge:p.fundingBridge}:{}),circleUserToken:current.userToken})
   if(baseFunding&&!cash&&(data.quote?.purpose!=='cash'||data.quote?.tokenOut?.symbol!=='USDC')||data.quote?.network!==p.network||(p.network==='solana'?data.quote?.walletAddress!==current.wallet.address:data.quote?.walletAddress?.toLowerCase()!==current.wallet.address.toLowerCase())||data.quote?.tokenIn?.symbol!==from||data.quote?.tokenOut?.symbol!==to)throw Error('Your wallet changed. Review this swap again.')
   return data as Prepared
 }
 async function prepare(){
  if(locked.current||pending||!enabled)return;locked.current=true;setBusy(true);setQuoteErrorOpen(false);setError('');setReviewNotice('');
  try{const data=preview?.key===previewKey&&preview.quote.expiresAt>Date.now()+POCKET_SWAP_REVIEW_WINDOW_MS?preview:await readQuote()
   if(mounted.current){setNow(Date.now());setPreview({...data,key:previewKey});setPreviewFailure('');setPreviewMessage('');setQuoteErrorOpen(false);setReview(data)}
  }catch(e){session.current=null;if(mounted.current){setError((e as Error).message);setQuoteErrorOpen(false)}}finally{locked.current=false;if(mounted.current)setBusy(false)}
 }
 async function refreshQuote(){
  if(!review||locked.current||pending)return
  setRefreshingQuote(true)
  try{await prepare()}finally{if(mounted.current)setRefreshingQuote(false)}
 }

 async function prepareApproval(){
  if(!review)throw Error('Review this swap again.')
  if(review.quote.expiresAt<=Date.now()){await refreshQuote();throw Error('Review refreshed quote')}
  try{if(p.adapter)await p.adapter.identity();else await getSession()}catch(reason){setError((reason as Error).message);throw reason}
 }
 async function sign(value:Prepared){
  if(!value.challengeId||!mounted.current)return value
  const current=await getSession(),q=value.quote
  if(p.network==='solana'?current.wallet.address!==q.walletAddress:current.wallet.address.toLowerCase()!==q.walletAddress.toLowerCase())throw Error('Reconnect the wallet used for this swap.')
  const total=q.tokenIn.native?formatUnits(parseUnits(q.amount,q.tokenIn.decimals)+parseUnits(q.fee,q.tokenIn.decimals)+parseUnits(q.rent||'0',q.tokenIn.decimals),q.tokenIn.decimals):q.amount
  if(p.network==='solana'){const signedTransaction=await executeCircleNativeSolanaChallenge({session:current as SolanaEmailSession,challengeId:value.challengeId,amount:q.amount,totalAmount:total,recipient:q.walletAddress,purpose:cashView?'cash':'swap',asset:q.tokenIn.symbol as 'SOL'|'USDC'|'USDT'});await api({action:'submit',quoteToken:value.quoteToken,signedTransaction});const approved={...value,approvalFinished:true};recoverySchedule.current.reset(value.quote.id);save(approved);return approved}
  await executeCircleEvmEmailChallenge({session:current as CircleEvmEmailSession,challengeId:value.challengeId,approval:{asset:q.tokenIn.symbol as 'ETH'|'POL'|'USDC'|'USDT'|'EURC',amount:q.amount,totalAmount:total,purpose:cashView?'cash':'swap'},pendingMessage:cashView?'Your cash top-up is still being checked. Open Activity to check its status.':'Your swap is still being checked. Open Swap to check its status.'})
  const approved={...value,approvalFinished:true};recoverySchedule.current.reset(value.quote.id);save(approved);return approved
 }
 async function confirm(){
  if(!review||locked.current||displayedReview?.sufficientBalance!==true)return
  if(review.quote.expiresAt<=Date.now()){setReviewNotice('No swap was sent. Review the refreshed price and confirm again.');void refreshQuote();return}
  const approval=takePocketPaymentApproval();if(!approval){setError('Confirm with your PIN or fingerprint.');return}
  if(p.adapter){
   locked.current=true;setBusy(true);setError('');setReviewNotice('');let dispatched=false
   try{
    const data=await p.adapter.execute(review,approval.token,()=>{dispatched=true;save(review)})
    if(!dispatched)save(review)
    applyStatus(review,data)
   }catch(reason){if(mounted.current){
    const message=(reason as Error).message
    if(!dispatched||(reason as {confirmedNotSubmitted?:boolean}).confirmedNotSubmitted===true){
     setPending(null);setPreview(null);setPreviewFailure('');localStorage.removeItem(storageKey)
     if(message==='Approval cancelled.')setReview(null)
     else{setReview({...review,quote:{...review.quote,expiresAt:0}});setNow(Date.now());setReviewNotice(message==='Network fee changed. Review the swap again.'?'Network fee changed. Continue to review. No swap was sent.':'No swap was sent. '+message);refreshAttempt.current=0}
    }
    setError(message)
   }}
   finally{locked.current=false;if(mounted.current)setBusy(false)}
   return
  }
  locked.current=true;setBusy(true);setError('');setReviewNotice('');let requested=false,accepted=false
  try{const current=await getSession();if(!mounted.current)return;save(review);requested=true
   const data=await api({action:'execute',quoteToken:review.quoteToken,circleUserToken:current.userToken},approval.token);accepted=true
   const next={...review,challengeId:data.challengeId};save(next);if(!mounted.current)return
   if(data.status==='completed'||data.status==='failed'){applyStatus(next,data);return}
   const approved=await sign(next);await status(approved)
  }catch(e){if(mounted.current){
   const rejected=requested&&!accepted&&[400,401,403,409,422].includes((e as {status?:number}).status||0)
   if(rejected){localStorage.removeItem(storageKey);setPending(null)}
   if(rejected&&isPocketQuoteRejection(e)){
    // Refresh only a definitive pre-submission rejection, never an uncertain send.
    setReviewNotice('')
    setRefreshingQuote(true);
    setReview({...review,quote:{...review.quote,expiresAt:0}});setNow(Date.now())
    try{const fresh=await readQuote();if(mounted.current){setPreview({...fresh,key:previewKey});setPreviewFailure('');setPreviewMessage('');setReview(fresh);setReviewNotice((['amount','expectedOut','minimumOut','fee'] as const).some(field=>review.quote[field]!==fresh.quote[field])?'Review the updated amount before confirming.':'')}}
    catch{if(mounted.current){setReviewNotice('');setError('Could not update the price. Try again.')}}
    finally{if(mounted.current)setRefreshingQuote(false)}
   }else if(isPocketApprovalCancelled(e)){
    await handleApprovalDismissed(review)
   }else{setError((e as Error).message)}
  }}finally{locked.current=false;if(mounted.current)setBusy(false)}
 }
 async function resume(){
  if(!pending||locked.current)return;locked.current=true;setBusy(true);setError('')
  try{if(p.adapter){await status(pending);return}await getSession();const data=await status(pending);if(data.status==='awaiting_approval'&&!data.txHash&&!data.approvalFinished&&!pending.approvalFinished){await approvePocketSigningRetry();if(!mounted.current)return;const next={...pending,challengeId:data.challengeId};save(next);const approved=await sign(next);await status(approved)}}catch(e){if((e as {retryDismissed?:boolean})?.retryDismissed)return;if(mounted.current&&isPocketApprovalCancelled(e)){await handleApprovalDismissed(pending)}else{session.current=null;if(mounted.current)setError((e as Error).message)}}finally{locked.current=false;if(mounted.current)setBusy(false)}
 }
 function changeAsset(value:string,side:'from'|'to'){
  if(cash)return
  setReview(null);setError('');setAmount('')
  if(side==='from'){setFrom(value);if(value===to)setTo(from)}
  else{setTo(value);if(value===from)setFrom(to)}
 }
 const heldForMinimum=baseFunding?p.baseFundingHolding?.(from):undefined
 const belowMinimum=belowSwapMinimum(from,amount,heldForMinimum?.valueUsd!=null&&Number(heldForMinimum.quantity)>0?heldForMinimum.valueUsd/Number(heldForMinimum.quantity):undefined)
 const balance=p.balances[from]??null,valid=!belowMinimum&&/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount)&&Number(amount)>0&&(amount.split('.')[1]?.length??0)<=input.decimals
 const insufficient=balance!==null&&Number(amount)>balance
 const maxPreview=useRef<Prepared|null>(null)
 const presets=usePocketAmountPresets({balance,decimals:input.decimals,scope:[p.owner,p.network,from,to].join(':'),value:amount,maxDisabled:loading||!enabled,disabled:busy||approvalBusy||!!pending||!!review||!!p.fundingBridge,
  onChange:value=>{
   if(value===amount)return
   const saved=maxPreview.current;maxPreview.current=null
   if(saved&&saved.quote.amount===value&&saved.quote.expiresAt>Date.now()&&saved.quote.network===p.network&&saved.quote.tokenIn.symbol===from&&saved.quote.tokenOut.symbol===to){
    setPreview({...saved,key:[p.network,from,to,value].join(':')});setPreviewFailure('');setPreviewMessage('')
   }
   setAmount(value);setReview(null);setError('')
  },
  maximum:async()=>{
   maxPreview.current=null
   const quotes=new Map<string,Prepared>()
   const read=async(value:string)=>{const data=await readQuote(value);quotes.set(value,data);return data}
   const maximum=input.native?await pocketMaximum(balance!,input.decimals,read,data=>{
    const q=data.quote,fee=q.feeAsset===from&&!q.feeIncludedInInput&&!q.feeFromOutput?pocketBalanceUnits(q.fee,input.decimals):0n
    return (fee*120n+99n)/100n+pocketBalanceUnits(q.rent||'0',input.decimals)
   },data=>data.sufficientBalance===true):pocketPercentage(balance!,input.decimals,100)
   const verified=quotes.get(maximum)??await read(maximum)
   if(verified.sufficientBalance!==true||verified.quote.expiresAt<=Date.now())throw Error('Could not confirm the available amount.')
   maxPreview.current=verified
   return maximum
  }})
 const [priceOnly,setPriceOnly]=useState<{key:string;quote:Pick<Quote,'expectedOut'|'inputUsdPrice'|'outputUsdPrice'>}|null>(null)
 const cashEstimateOnly=baseFunding&&cash&&availabilityKnown&&(!enabled||insufficient)
 const priceOnlyMode=!p.adapter&&(cashEstimateOnly||insufficient&&!cash)
 const previewKey=[p.network,from,to,amount].join(':')
 const previewReader=useRef(readQuote);previewReader.current=readQuote
 useEffect(()=>{
  if(preview?.key!==previewKey){setPreview(null);setPreviewFailure('')}
  if(!valid||(!enabled&&!cashEstimateOnly)||loading||busy||approvalBusy||quoteErrorOpen||review||pending||preview?.key===previewKey)return
  let cancelled=false,timer:ReturnType<typeof setTimeout>
  async function displayPrice(){
      const {quote}=await api({action:'preview',network:p.network,from,to,amount})
      if(cancelled)return
      if(!quote?.indicative || quote.executionAvailable!==false || quote.network!==p.network || quote.tokenIn?.symbol!==from || quote.tokenOut?.symbol!==to || Number(quote.amount)!==Number(amount) || !(Number(quote.expectedOut)>0))throw Error('Price unavailable.')
      setPriceOnly({key:previewKey,quote})
  }
  async function update(){
   if(cancelled)return
   if(document.visibilityState==='hidden'){timer=setTimeout(update,1000);return}
   try{
    if(priceOnlyMode){
      await displayPrice();if(cancelled)return;setPreviewFailure('');setPreviewMessage('')
      return
    }
    const data=await previewReader.current();if(cancelled)return
    setPreview({...data,key:previewKey});setPreviewFailure('');setPreviewMessage('')
    // Keep this indicative amount while idle. Continue revalidates expired quotes.
   }catch(reason){
    if(cancelled)return
    const message=(reason as Error).message||'Could not update the price. Try again.'
    setPreview(null);setPreviewMessage(message);setPreviewFailure(previewKey)
    if(!priceOnlyMode&&!p.adapter&&/^Insufficient (?:ETH|POL|SOL|USDC|USDT|EURC|balance|funds)\b/i.test(message)){
     try{await displayPrice()}catch{/* The funding error remains visible if pricing is unavailable. */}
    }
   }
  }
  timer=setTimeout(()=>void update(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
  return()=>{cancelled=true;clearTimeout(timer)}
 },[previewKey,valid,cashEstimateOnly,insufficient,balance,enabled,loading,busy,approvalBusy,quoteErrorOpen,review,pending])
 const estimate=preview?.key===previewKey?preview.quote:(priceOnlyMode||previewFailure===previewKey)&&priceOnly?.key===previewKey?priceOnly.quote:undefined
 const previewFailed=previewFailure===previewKey
 const cashMinimum=cashView&&(belowMinimum||previewFailed&&previewMessage==='Minimum top-up is $1.00.'||belowSwapMinimum(from,amount,estimate?.inputUsdPrice))
 const cashIssue=cashView?pocketCashAmountIssue(presets.error||error||(previewFailed?previewMessage:''),from):null
 const cashOutputIssue=cashView&&!cashMinimum?(cashIssue?.label||(previewFailed&&!insufficient&&!review&&!pending&&!estimate?'Amount unavailable':undefined)):undefined
 const quoteShortfall=(preview?.key===previewKey && preview.sufficientBalance===false) || previewFailed&&/^Insufficient (?:BNB|ETH|POL|SOL|USDC|USDT|EURC|balance|funds)\b/i.test(previewMessage)
 const previewLoading=valid&&(enabled||cashEstimateOnly)&&!loading&&!review&&!pending&&!estimate&&!previewFailed
 const emptyCashValue=cashView&&(cashMinimum||insufficient||quoteShortfall||cashIssue?.label==='Amount too small')
 const displayedReview=review||pending
 const q=displayedReview?.quote,expired=!!q&&q.expiresAt<=now
 const ReviewActions=cashView?'div':Fragment
 const cashFiat=usePocketCashReviewFiat(cashView)
 const fundingHolding=cashView?p.baseFundingHolding?.(from):undefined
 const entryPrice=(q||estimate)?.inputUsdPrice??(Number(fundingHolding?.quantity)>0&&fundingHolding?.valueUsd!=null?fundingHolding.valueUsd/Number(fundingHolding.quantity):undefined)
 const inputEquivalent=(value:string)=>cashView?cashFiat.equivalent(value||'0',from,entryPrice):fiat(p.network,from,value,entryPrice)
 const reviewToken=(quantity:string,symbol:string,price?:number,suffix?:string)=><PocketSwapPaidWith compact={cashView} network={p.network} amount={quantity} symbol={symbol} price={price} suffix={suffix} equivalentOverride={cashView?(cashFiat.equivalent(quantity,symbol,price??(symbol===from?entryPrice:undefined))??''):undefined} equivalentLoading={cashView&&cashFiat.loading}/>

 // Privy swaps follow X Layer: after dispatch, stay processing and poll; elapsed time is not an approval failure.
 // Signed Solana swaps recover on chain; EVM recovery may need the wallet session
 // after a restart. Neither case should offer another approval once signing finished.
 const retryApproval=!p.adapter&&!!pending&&!busy&&(pending.approvalFinished
  ?p.network!=='solana'&&!session.current
  :pendingStatus==='awaiting_approval'||now-(pending.startedAt||now)>=POCKET_BRIDGE_PENDING_DELAY_MS||(!session.current&&!!pending.challengeId&&pendingStatus==='pending'))
 return <section className={"pocket-keypad-layout"+(cash?" pocket-earn-keypad":"")}><div className="pocket-keypad-fields space-y-3">
  <PocketExchangeLayout cashUsd={cashView?(cashMinimum?0:(q||estimate)?.expectedOut??0):undefined} insufficientFunds={!cashView&&(insufficient||quoteShortfall)} onReverse={cashView?undefined:()=>{if(locked.current||busy||approvalBusy||pending)return;setReview(null);setError('');setAmount('');setFrom(to);setTo(from)}} source={<PocketSelect ariaLabel="Input asset" value={from} options={assets.filter(a=>baseFunding?p.baseFundingOptions?.includes(a.symbol):!cash||isCashInputAsset(a.symbol)).map(a=>({value:a.symbol,label:baseFunding&&a.symbol==='cNGN'&&p.baseCngnUnavailable?'cNGN (Unavailable)':a.symbol,disabled:!!(baseFunding&&a.symbol==='cNGN'&&p.baseCngnUnavailable),holding:baseFunding&&p.baseFundingHolding?{network:p.network,asset:a.symbol,...p.baseFundingHolding(a.symbol)}:{network:p.network,asset:a.symbol,quantity:p.balances[a.symbol]??p.displayBalances?.[a.symbol]??null,stale:p.balances[a.symbol]==null&&p.displayBalances?.[a.symbol]!=null}}))} disabled={cash&&!baseFunding||busy||approvalBusy||!!pending} onChange={v=>baseFunding?p.onBaseFundingAsset?.(v):changeAsset(v,'from')}/>} destination={<PocketSelect ariaLabel="Output asset" value={to} options={assets.filter(a=>!cash||a.symbol==='USDC').map(a=>({value:a.symbol,label:cashView?'Cash':a.symbol,holding:{network:p.network,asset:a.symbol,quantity:p.balances[a.symbol]??p.displayBalances?.[a.symbol]??null,stale:p.balances[a.symbol]==null&&p.displayBalances?.[a.symbol]!=null}}))} disabled={cashView||busy||approvalBusy||!!pending} onChange={v=>changeAsset(v,'to')}/>} available={balance===null?<PocketBalanceRefresh lastKnown={p.displayBalances?.[from]!=null?formatPocketSwapAmount(p.displayBalances[from]!,from)+' '+from:undefined} loading={p.balanceLoading} failed={p.balanceFailed}/>:formatPocketSwapAmount(balance,from)+' '+from} amount={amount} amountSymbol={from} amountLabel={cashView?"Cash amount":"Swap amount"} onAmount={value=>{if(p.fundingBridge||value===amount)return;setAmount(value);setReview(null);setError('')}} decimals={input.decimals} disabled={Boolean(p.fundingBridge)||busy||approvalBusy||!!pending} outputIssue={emptyCashValue?undefined:cashOutputIssue} outputUnavailable={!emptyCashValue&&Boolean((previewFailed || availabilityKnown&&!enabled&&!cashEstimateOnly) && !q && !estimate)} output={q?formatPocketSwapAmount(q.expectedOut,output.symbol):estimate?formatPocketSwapAmount(estimate.expectedOut,output.symbol):emptyCashValue?'0.00':undefined} availableEquivalent={balance==null?undefined:inputEquivalent(String(balance))} inputUsd={inputEquivalent(amount)} outputUsd={cashView?undefined:fiat(p.network,to,(q||estimate)?.expectedOut||(Number(amount)>0?'NaN':'0'),(q||estimate)?.outputUsdPrice)} outputAsset={cashView?'USD':output.symbol} hideOutputAsset inputLoading={presets.busy} loading={!emptyCashValue&&(presets.busy||loading||(busy&&!pending)||previewLoading)}/>


  </div><div className="pocket-keypad-dock space-y-2"><div className={cashView?"pocket-cash-feedback":"contents"}>{!displayedReview&&!busy&&<PocketActionFeedback centered message={cashMinimum||belowMinimum||previewMessage===SWAP_MINIMUM_MESSAGE?'Minimum amount is $1.00.':cashOutputIssue?(cashIssue?.hint||''):presets.error?(cashView?presets.error.replace('for this swap and network fee','to add cash and cover the network fee'):presets.error):insufficient||quoteShortfall?'Insufficient funds.':error||(!loading&&availabilityKnown&&!enabled?(cash?'Cash funding is temporarily unavailable.':labels[p.network]+' swaps are not available yet.'):previewFailed?previewMessage:'')}/ >}</div>{pending?<button type="button" className="pocket-cta-primary w-full" disabled={busy||approvalBusy||!pendingSheetDismissed} onClick={()=>setPendingSheetDismissed(false)}>{pendingSheetDismissed?(cashView&&busy&&!pending.approvalFinished?confirmingCashTopUp:retryApproval?'Continue':cashView?confirmingCashTopUp:'Processing conversion'):'Continue'}</button>:<button type="button" className={cashView?"pocket-cta-primary pocket-bank-progress w-full":"pocket-cta-primary w-full"} aria-busy={cashView&&busy&&!returningToReview} disabled={cashMinimum||presets.busy||busy||approvalBusy||!!pending||loading||!enabled||!valid||insufficient||quoteShortfall||(!p.adapter&&preview?.key!==previewKey)||!!(cashView&&(presets.error||previewFailed||!preview||preview.key!==previewKey))} onClick={()=>void prepare()}>{cashView?<span>Continue</span>:busy?'Updating':!baseFunding&&availabilityKnown&&!enabled&&valid?'Coming soon':'Continue'}</button>}<PocketAmountKeypad presets={presets} value={amount} onChange={value=>{if(p.fundingBridge||value===amount)return;setAmount(value);setReview(null);setError('')}} decimals={input.decimals} disabled={Boolean(p.fundingBridge)||busy||approvalBusy||!!displayedReview}/></div>
  {!result&&(!pending||!pendingSheetDismissed)&&displayedReview&&q&&<PocketSwapConfirmationSheet conversionTerms={cashView||pending?undefined:JSON.stringify([p.owner,p.network,q.walletAddress,q.tokenIn,q.tokenOut,q.amount,q.expectedOut,q.minimumOut,q.fee,q.feeAsset,q.feeFromOutput,q.feeIncludedInInput,q.rent,q.positiveSlippageFee,q.providerPriceImprovementFee])} title={cashView?"Confirm top-up":"Confirm conversion"} busy={(busy||approvalBusy)&&!returningToReview} onClose={()=>void closeReview()}>
   <PocketConfirmationDetails conversionAsset={cashView?undefined:q.tokenOut.symbol} amountContent={cashView?<PocketCashReviewAmount amount={q.expectedOut} equivalent={cashFiat.equivalent(q.expectedOut,'USDC')} loading={cashFiat.loading}/>:undefined} preferEquivalent={!cashView} equivalent={cashView?undefined:reviewFiat(p.network,q.tokenOut.symbol,q.expectedOut,q.outputUsdPrice)} amount={formatPocketSwapAmount(q.expectedOut,cashView?'USD':q.tokenOut.symbol)+' '+(cashView?'USD':q.tokenOut.symbol)} rows={[[cashView?"Top up with":"Paid with",reviewToken(q.amount,q.tokenIn.symbol,q.inputUsdPrice)],["Network",labels[p.network]],["Network fee",reviewToken(q.fee,q.feeAsset,q.feeAsset===q.tokenIn.symbol?q.inputUsdPrice:q.feeAsset===q.tokenOut.symbol?q.outputUsdPrice:undefined,q.feeFromOutput||q.feeIncludedInInput?' · included':'')],...(q.rent&&Number(q.rent)>0?[["Account rent",reviewToken(q.rent,'SOL')] as [string,React.ReactNode]]:[]),...(!q.feeFromOutput&&q.tokenIn.native?[["Total",reviewToken(formatUnits(parseUnits(q.amount,q.tokenIn.decimals)+parseUnits(q.fee,q.tokenIn.decimals)+parseUnits(q.rent||'0',q.tokenIn.decimals),q.tokenIn.decimals),q.tokenIn.symbol,q.inputUsdPrice)] as [string,React.ReactNode]]:[])]}/>
   <PocketActionFeedback centered expired={!pending&&expired} status={Boolean(pending)||Boolean(reviewNotice)} message={reviewNotice||(!pending||isPocketApprovalCancelled(error)?error:error?((p.adapter||pending.approvalFinished)?(now-(pending.startedAt||now)>=30000?(cashView?'Your cash top-up is still being confirmed.':'Your swap is still being confirmed.'):''):retryApproval?'Approval did not finish. Confirm to continue.':cashView?'Checking top-up status.':'Checking your swap status.'):'')}/>
   <ReviewActions {...(cashView?{className:"pocket-bank-progress"}:{})}>
   {pending&&returningToReview?<button type="button" className="pocket-cta-primary w-full" disabled>Continue</button>:pending?<PocketSlideAction approvalRequired={false} onPrepare={async()=>{}} onConfirm={()=>void resume()} status={retryApproval?'idle':'pending'} disabled={!retryApproval} labels={{idle:!pending.approvalFinished&&pendingStatus==='awaiting_approval'?(cashView?'Confirm top-up':'Confirm conversion'):'Continue',pending:cashView?confirmingCashTopUp:(p.adapter||pending.approvalFinished)?'Processing conversion':'Confirming conversion'}}/>:expired&&!cashView?<ConversionRefreshButton busy={refreshingQuote} refresh={refreshQuote}/>:expired?<button type="button" className="pocket-cta-primary w-full" disabled={refreshingQuote||busy||approvalBusy} aria-busy={refreshingQuote||busy||approvalBusy} onClick={()=>void refreshQuote()}><span>Confirm top-up</span></button>:<PocketSlideAction loadingContent={cashView&&refreshingQuote} onPrepare={prepareApproval} onApprovalBusyChange={setApprovalBusy} onConfirm={()=>void confirm()} status={busy||pending?'pending':'idle'} disabled={busy||!!pending||refreshingQuote||displayedReview?.sufficientBalance!==true||expired} labels={{idle:cashView?(approvalBusy?confirmingCashTopUp:'Confirm top-up'):'Confirm conversion',disabled:expired||refreshingQuote?(cashView?'Confirm top-up':'Continue'):displayedReview?.sufficientBalance!==true?'Insufficient balance':cashView?'Confirm top-up':'Confirm conversion',pending:cashView?confirmingCashTopUp:'Confirming conversion'}}/>}
   </ReviewActions>


  </PocketSwapConfirmationSheet>}

  {result&&pending&&<PocketExchangeProgressSheet activityRow={cashView&&result.status==='completed'?{source:'wallet-swap',cashFunding:true,cashInputUsdPrice:pending.quote.inputUsdPrice,destinationAsset:'USDC',destination:'Cash balance',receivedAmount:result.amountOut,assetSymbol:pending.quote.tokenIn.symbol,amount:pending.quote.amount,feeAmount:result.fee??pending.quote.fee,feeAsset:result.feeAsset||pending.quote.feeAsset,chain:p.network,txHash:result.txHash||'',eventId:pending.quote.id,providerReference:pending.quote.id,payer:pending.quote.walletAddress,memo:'Cash funding',paycrestStatus:'completed',ts:pending.startedAt||Date.now()}:p.network==='bsc'?bscSwapActivity({id:pending.quote.id,wallet:pending.quote.walletAddress,from:pending.quote.tokenIn.symbol,to:pending.quote.tokenOut.symbol,amount:pending.quote.amount,amountOut:result.amountOut,fee:result.fee,feeAsset:result.feeAsset,txHash:result.txHash,status:result.status,createdAt:pending.startedAt||Date.now()}):cash?cashConversionActivity({asset:pending.quote.tokenIn.symbol as CashInputAsset,id:pending.quote.id,wallet:pending.quote.walletAddress,amount:pending.quote.amount,amountOut:result.amountOut,fee:pending.quote.fee,txHash:result.txHash,status:result.status,createdAt:pending.startedAt||Date.now()}):{source:'wallet-swap',assetSymbol:pending.quote.tokenIn.symbol,amount:pending.quote.amount,destinationAsset:pending.quote.tokenOut.symbol,receivedAmount:result.amountOut,feeAsset:result.feeAsset||pending.quote.feeAsset,feeAmount:result.fee??pending.quote.fee,chain:p.network,providerReference:pending.quote.id,eventId:pending.quote.id,txHash:result.txHash||'',ts:pending.startedAt||Date.now(),payer:pending.quote.walletAddress,memo:'Swap',direction:'out',paycrestStatus:result.status,receiptInputUsdPrice:pending.quote.inputUsdPrice,receiptOutputUsdPrice:pending.quote.outputUsdPrice}} title={cashView?"Cash funding":"Swap"} state={result.status==='completed'?'successful':'failed'} statusLabel={cashView?(result.status==='completed'?'Added to cash balance':'Cash funding failed'):(result.status==='completed'?'Conversion successful':'Conversion failed')} amount={result.status==='completed'&&result.amountOut?formatPocketSwapAmount(result.amountOut,cashView?'USD':pending.quote.tokenOut.symbol)+' '+(cashView?'USD':pending.quote.tokenOut.symbol):formatPocketSwapAmount(pending.quote.amount,pending.quote.tokenIn.symbol)+' '+pending.quote.tokenIn.symbol} detailsRows={[["Paid with",formatPocketSwapAmount(pending.quote.amount,pending.quote.tokenIn.symbol)+' '+pending.quote.tokenIn.symbol],["Network",labels[p.network]],...(result.status==='completed'?[["Network fee",formatPocketSwapAmount(result.fee??pending.quote.fee,result.feeAsset||pending.quote.feeAsset)+' '+(result.feeAsset||pending.quote.feeAsset)] as [string,string]]:[]),...(result.txHash?[["Transaction",result.txHash] as [string,string]]:[])]} onDone={()=>{setPreview(null);setPreviewFailure('');setPending(null);setResult(null);setPendingSheetDismissed(false);setAmount(p.initialAmount||'');setError('');p.onCashDone?.(result.status);if(cash)localStorage.removeItem(storageKey)}}/>}
 </section>
}
