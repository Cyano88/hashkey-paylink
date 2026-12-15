import {StockCashEntry} from './PocketCashEntrySheet'
import {useContext as useFundingContext} from 'react'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import {belowSwapMinimum,SWAP_MINIMUM_MESSAGE} from '../lib/pocketSwapMinimum'
import {useNavigate} from 'react-router-dom'
import {POCKET_BASE_PATH,POCKET_ROUTES} from '../lib/pocketRoutes'
import {crossBridgeAwaitsApproval} from '../lib/pocketCrossBridgeApproval'
import {POCKET_BRIDGE_QUOTE_DEBOUNCE_MS,POCKET_BRIDGE_SUBMISSION_WINDOW_MS} from '../lib/pocketBridgeQuoteTiming'
import {useEffect,useRef,useState} from 'react'
import {useAuthorizationSignature} from '@privy-io/react-auth'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import {executeCircleNativeSolanaChallenge,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {crossBridgeSelectionKey,type CrossBridgeSelection} from '../lib/pocketCrossBridgeSelection'
import {crossBridgeAssets} from '../lib/pocketCrossBridgeAssets'
import {POCKET_CNGN} from '../lib/pocketCngn'
import {crossBridgeRequest} from '../api/pocketCrossBridgeClient'
export {crossBridgeRequest} from '../api/pocketCrossBridgeClient'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {beginPocketOperation,endPocketOperation,trackPocketOperation,readPocketOperations,POCKET_OPERATIONS_UPDATED,type PocketOperation} from '../lib/pocketOperationRecovery'
import {samePocketBridgeOperationRoute} from '../lib/pocketBridgeOperation'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
import PocketCrossBridgeForm from './PocketCrossBridgeForm'
import PocketSlideAction from './PocketSlideAction'
import usePocketBscBalances from '../hooks/usePocketBscBalances'

type Network=CrossBridgeSelection['source']
type Props={onSameNetwork?(network:Network,asset:string,output?:string):void;fixedDestination?:{network:Network;asset:string};displayBalance?(network:Network,asset:string):number|string|undefined;balanceLoading?:boolean;balanceFailed?:boolean;owner:string;initial:CrossBridgeSelection;getAccessToken():Promise<string|null>;ensureWallet(network:Network):Promise<{address:string}|null>;getSession(network:Network,address:string):Promise<CircleEvmEmailSession>;getSolanaSession(address:string):Promise<SolanaEmailSession>;balance(network:Network,asset:string):number|string|undefined;onRequote?(id:string):void;onBusyChange(busy:boolean):void;onTracked(pending:any):void;onArc(side:'source'|'destination',selection:CrossBridgeSelection):void;refresh():Promise<unknown>}
function sourceReleased(record:PocketOperation){
 return ['completed','refunded','not_submitted','cancelled'].includes(record.state)||
  record.state==='failed'&&!!record.pending.txHash||
  record.pending.sourceConfirmed===true&&!!record.pending.txHash
}
/** Uses the same review, device approval, progress and Activity journal as the existing bridges. */
export default function PocketCrossBridgePanel(p:Props){
 const stocks=useFundingContext(StockCashEntry)
 const [selection,setSelection]=useState(p.fixedDestination?{...p.initial,destination:p.fixedDestination.network,to:p.fixedDestination.asset}:p.initial),[amount,setAmount]=useState(''),[quote,setQuote]=useState<any>(null),[pending,setPending]=useState<any>(null),[busy,setBusy]=useState(false),[approvalBusy,setApprovalBusy]=useState(false),[quoting,setQuoting]=useState(false),[error,setError]=useState(''),[routeUnavailable,setRouteUnavailable]=useState(false),[quoteNotice,setQuoteNotice]=useState(''),[refresh,setRefresh]=useState(0)
 const navigate=useNavigate()
 const [blockedWallet,setBlockedWallet]=useState('')
 const blockingIds=useRef<string[]>([])
 const walletBlocked=blockedWallet===p.owner+':'+selection.source
 useEffect(()=>{
  if(!walletBlocked||!blockingIds.current.length)return
  const check=()=>{
   const records=readPocketOperations(p.owner)
   if(!blockingIds.current.every(id=>records.some(r=>r.id===id&&sourceReleased(r))))return
   blockingIds.current=[]
   setBlockedWallet('');setError('');setQuote(null);setRefresh(n=>n+1)
  }
  check()
  window.addEventListener(POCKET_OPERATIONS_UPDATED,check)
  return ()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,check)
 },[walletBlocked,p.owner])
 const {generateAuthorizationSignature}=useAuthorizationSignature(),version=useRef(0),lock=useRef(false),auth=useRef<CircleEvmEmailSession|null>(null),owner=useRef(p.owner),currentPending=useRef<any>(null)
 const [celoHoldings,setCeloHoldings]=useState<{address:string;values:Record<string,number>;unavailableAssets:string[];loading:boolean;unavailable:boolean}>({address:'',values:{},unavailableAssets:[],loading:false,unavailable:false})
 const [baseCngn,setBaseCngn]=useState<{address:string;quantity:number|undefined;loading:boolean;unavailable:boolean}>({address:'',quantity:undefined,loading:false,unavailable:false})
 const ensureWalletRef=useRef(p.ensureWallet);ensureWalletRef.current=p.ensureWallet
 owner.current=p.owner
 const bsc=usePocketBscBalances(),held=bsc.holdings.find(h=>h.symbol===selection.from)
 const maximumSelected=useRef(false)
 const rejectedReview=useRef<any>(null)
 const mounted=useRef(true)
 const key=crossBridgeSelectionKey(selection),available=selection.source==='bsc'?(held?.known&&!held.stale?held.quantity:undefined):selection.source==='celo'?(selection.from==='cNGN'&&celoHoldings.unavailableAssets.includes('cNGN')?undefined:celoHoldings.address?celoHoldings.values[selection.from]:undefined):selection.source==='base'&&selection.from==='cNGN'?(baseCngn.unavailable?undefined:baseCngn.quantity):p.balance(selection.source,selection.from)
 const belowMinimum=!p.fixedDestination&&belowSwapMinimum(selection.from,amount)
 const [feeShortfall,setFeeShortfall]=useState<{key:string;amount:string}|null>(null)
 const insufficient=available!==undefined&&Number(amount)>Number(available)
 const returnPreviewOnly=selection.source==='celo'&&selection.from==='cNGN'&&selection.destination==='base'&&selection.to==='USDC'
 const priceOnly=insufficient||returnPreviewOnly
 const [pricePreview,setPricePreview]=useState<{key:string;amount:string;receive:string;receiveUsdValue?:number;expiresAt:number}|null>(null)
 const valid=(v:number)=>v===version.current&&owner.current===p.owner
 useEffect(()=>{
  if(selection.source!=='celo'&&selection.destination!=='celo')return
  let stopped=false,running=false,retries=0,timer:ReturnType<typeof setTimeout>|undefined
  const load=async()=>{
   if(stopped||running||document.visibilityState==='hidden'||navigator.onLine===false)return
   running=true
   setCeloHoldings(current=>({...current,loading:true,unavailable:false}))
   try{
    const wallet=await ensureWalletRef.current('celo'),address=wallet?.address||''
    if(!address){if(!stopped)setCeloHoldings({address:'',values:Object.fromEntries(crossBridgeAssets('celo').map(token=>[token.symbol,0])),unavailableAssets:[],loading:false,unavailable:false});retries=0;return}
    if(!/^0x[0-9a-fA-F]{40}$/.test(address))throw Error('Celo wallet is not ready')
    const {createPublicClient,formatUnits,http,parseAbi,getAddress}=await import('viem')
    const {celo}=await import('viem/chains')
    const client=createPublicClient({chain:celo,transport:http(undefined,{retryCount:0,timeout:8000})})
    const account=getAddress(address),abi=parseAbi(['function balanceOf(address) view returns (uint256)'])
    const rows=await Promise.all(crossBridgeAssets('celo').map(async token=>{
     try{
      const raw=token.native?await client.getBalance({address:account}):await client.readContract({address:getAddress(token.address),abi,functionName:'balanceOf',args:[account]})
      const quantity=Number(formatUnits(raw,token.decimals))
      if(!Number.isFinite(quantity)||quantity<0)throw Error('Invalid wallet balance')
      return {symbol:token.symbol,quantity}
     }catch{return {symbol:token.symbol,quantity:undefined}}
    }))
    retries=0
    if(!stopped){const values=Object.fromEntries(rows.filter(row=>row.quantity!==undefined).map(row=>[row.symbol,row.quantity!]));setCeloHoldings({address,values,unavailableAssets:rows.filter(row=>row.quantity===undefined).map(row=>row.symbol),loading:false,unavailable:rows.every(row=>row.quantity===undefined)})}
   }catch{
    retries=Math.min(retries+1,3)
    if(!stopped)setCeloHoldings(current=>({...current,loading:false,unavailable:true}))
   }finally{
    running=false
    if(!stopped)timer=setTimeout(()=>void load(),retries?Math.min(60000,15000*2**(retries-1)):30000)
   }
  }
  const resume=()=>{if(timer)clearTimeout(timer);void load()}
  const onVisibility=()=>{if(document.visibilityState==='visible')resume()}
  void load();window.addEventListener('focus',resume);window.addEventListener('online',resume);document.addEventListener('visibilitychange',onVisibility)
  return()=>{stopped=true;if(timer)clearTimeout(timer);window.removeEventListener('focus',resume);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',onVisibility)}
 },[p.owner,selection.source,selection.destination])
 useEffect(()=>{
  if(selection.source!=='base'&&selection.destination!=='base')return
  let stopped=false,running=false,retries=0,timer:ReturnType<typeof setTimeout>|undefined
  const load=async()=>{
   if(stopped||running||document.visibilityState==='hidden'||navigator.onLine===false)return
   running=true;setBaseCngn(current=>({...current,loading:true,unavailable:false}))
   try{
    const wallet=await ensureWalletRef.current('base'),address=wallet?.address||''
    if(!address){if(!stopped)setBaseCngn({address:'',quantity:0,loading:false,unavailable:false});retries=0;return}
    if(!/^0x[0-9a-fA-F]{40}$/.test(address))throw Error('Base wallet is not ready')
    const {createPublicClient,formatUnits,http,parseAbi,getAddress}=await import('viem')
    const {base}=await import('viem/chains')
    const client=createPublicClient({chain:base,transport:http(undefined,{retryCount:0,timeout:8000})})
    if(await client.getChainId()!==8453)throw Error('Base network changed')
    const units=await client.readContract({address:getAddress(POCKET_CNGN.base.address),abi:parseAbi(['function balanceOf(address) view returns (uint256)']),functionName:'balanceOf',args:[getAddress(address)]})
    const quantity=Number(formatUnits(units,POCKET_CNGN.base.decimals))
    if(!Number.isFinite(quantity)||quantity<0)throw Error('Invalid cNGN wallet balance')
    retries=0;if(!stopped)setBaseCngn({address,quantity,loading:false,unavailable:false})
   }catch{
    retries=Math.min(retries+1,3)
    if(!stopped)setBaseCngn(current=>({...current,loading:false,unavailable:true}))
   }finally{
    running=false
    if(!stopped)timer=setTimeout(()=>void load(),retries?Math.min(60000,15000*2**(retries-1)):30000)
   }
  }
  const resume=()=>{if(timer)clearTimeout(timer);void load()},onVisibility=()=>{if(document.visibilityState==='visible')resume()}
  void load();window.addEventListener('focus',resume);window.addEventListener('online',resume);document.addEventListener('visibilitychange',onVisibility)
  return()=>{stopped=true;if(timer)clearTimeout(timer);window.removeEventListener('focus',resume);window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',onVisibility)}
 },[p.owner,selection.source,selection.destination])
 useEffect(()=>{p.onBusyChange(busy||approvalBusy);return()=>p.onBusyChange(false)},[busy,approvalBusy,p.onBusyChange])
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;version.current++}},[])
 const api=(body?:Record<string,unknown>,approval?:string)=>crossBridgeRequest(p.getAccessToken,body,approval)
 const save=(value:any,state:'processing'|'completed'|'failed'|'refunded'|'cancelled'|'not_submitted'|'awaiting_approval'|'needs_review'='processing')=>{
  const safe={...(stocks?{stockFunding:true,deliveryObserved:value.deliveryObserved===true,deliveryConfirmed:value.deliveryConfirmed===true}:{}),quote:value.quote,quoteToken:value.quoteToken,challengeId:value.challengeId,txHash:value.txHash,destinationTxHash:value.destinationTxHash,amountOut:value.amountOut,refundAsset:value.refundAsset,refundAmount:value.refundAmount,refundNetwork:value.refundNetwork,refundTxHash:value.refundTxHash,approvalCompleted:value.approvalCompleted,preparingApproval:value.preparingApproval,signedTransaction:value.signedTransaction,submissionError:value.submissionError,submissionErrorCode:value.submissionErrorCode}
  currentPending.current=safe;setPending(safe);trackPocketOperation(p.owner,'bridge',safe,state);return safe
 }
 async function requestQuote(maximum=maximumSelected.current){
  if(walletBlocked||lock.current||pending||(!maximum&&belowMinimum)||(!maximum && !Number(amount)))return
  maximumSelected.current=maximum;const previous=rejectedReview.current;rejectedReview.current=null;const v=++version.current;setQuoting(true);setError('');setRouteUnavailable(false);setQuoteNotice('');setQuote(null)
  async function loadPreview(){
    const {estimate}=await api({action:'preview',...selection,amount})
    if(!valid(v))return
    if(!estimate || crossBridgeSelectionKey(estimate)!==key || estimate.amount!==amount || !(Number(estimate.receive)>0) || estimate.expiresAt<=Date.now())throw Error('Price unavailable.')
    setPricePreview({key,amount,receive:estimate.receive,receiveUsdValue:estimate.receiveUsdValue??(selection.to==='USDC'?Number(estimate.receive):undefined),expiresAt:estimate.expiresAt})
  }
  try{
   if(returnPreviewOnly&&maximum){if(available!==undefined)setAmount(String(available));return}
   if(priceOnly && !maximum){await loadPreview();return}
   const [source]=await Promise.all([p.ensureWallet(selection.source),p.ensureWallet(selection.destination)])
   if(!valid(v))return
   if(!source)throw Error('Open your source wallet to continue.')
   const session=['bsc','xlayer','celo','solana'].includes(selection.source)?null:await p.getSession(selection.source,source.address)
   if(!valid(v))return;auth.current=session
   const result=await api({action:'quote',...selection,amount:maximum?'0':amount,maximum,circleUserToken:session?.userToken})
   if(!valid(v))return
   if(result.quote.selectionKey!==key||result.quote.rail!=='cross'||(selection.source==='solana'?result.quote.walletAddress!==source.address:result.quote.walletAddress.toLowerCase()!==source.address.toLowerCase()))throw Error('Your bridge wallets changed. Review again.')
   if(maximum){maximumSelected.current=true;setAmount(result.quote.amount)}
   else if(result.quote.amount!==amount)throw Error('Bridge amount changed. Review again.')
   setFeeShortfall(null);setQuote(result)
   if(previous&&previous.selectionKey===result.quote.selectionKey&&['amount','receive','fee','total'].some(field=>previous[field]!==result.quote[field]))setQuoteNotice('Review the updated amount before confirming.')
  }catch(e){
   if(valid(v)){
    const failure=e as Error&{code?:string}
    setError(failure.message);setRouteUnavailable(failure.code==='route_unavailable'||failure.code==='unsupported_asset')
    setFeeShortfall(!maximum&&failure.code==='insufficient_balance'?{key,amount}:null)
    if(!maximum && (failure.code==='insufficient_balance'||failure.code==='insufficient_native_celo')){
     const estimate=(e as {estimate?:{source:string;destination:string;from:string;to:string;amount:string;receive:string;receiveUsdValue?:number;fee:string;total:string;expiresAt:number}}).estimate
     if(estimate && estimate.source===selection.source && estimate.destination===selection.destination && estimate.from===selection.from && estimate.to===selection.to && Number(estimate.amount)===Number(amount) && Number(estimate.receive)>0 && estimate.expiresAt>Date.now()){
      setPricePreview({key,amount,receive:estimate.receive,receiveUsdValue:estimate.receiveUsdValue,expiresAt:estimate.expiresAt})
      setError('Insufficient funds. Fee '+formatPocketAssetAmount(estimate.fee,selection.from)+' '+selection.from+'. Total '+formatPocketAssetAmount(estimate.total,selection.from)+' '+selection.from)
     }else await loadPreview().catch(()=>{})
    }
   }
  }finally{if(valid(v))setQuoting(false)}
 }
 const requestRef=useRef(requestQuote);requestRef.current=requestQuote
 useEffect(()=>{if(pending||quote?.quote.selectionKey===key&&quote?.quote.amount===amount)return;const timer=setTimeout(()=>void requestRef.current(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS);return()=>{clearTimeout(timer);version.current++}},[amount,key,refresh,pending,priceOnly])
 useEffect(()=>{
  if(!pricePreview||pricePreview.key!==key||pricePreview.amount!==amount||pending||quote)return
  const renew=()=>{if(!document.hidden&&Date.now()>=pricePreview.expiresAt-5000)setRefresh(n=>n+1)}
  const timer=window.setTimeout(renew,Math.max(0,pricePreview.expiresAt-Date.now()-5000))
  document.addEventListener('visibilitychange',renew)
  return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',renew)}
 },[pricePreview,key,amount,pending,quote])
 const changeAmount=(value:string)=>{if(lock.current||pending)return;setQuoteNotice('');rejectedReview.current=null;maximumSelected.current=false;version.current++;setQuoting(false);setQuote(null);setError('');setRouteUnavailable(false);setAmount(value)}
 async function cancel(){
  const saved=currentPending.current
  if(saved){if(!await cancelPocketBridge(p.owner,saved,p.getAccessToken))return}
  setQuoteNotice('');rejectedReview.current=null;maximumSelected.current=false;version.current++;setQuoting(false);setPending(null);currentPending.current=null;setQuote(null);setAmount('');setError('')
 }
 async function execute(){
  if(walletBlocked||lock.current||!quote)return
  if(quote.quote.expiresAt<=Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS){setError('No bridge was sent. Review the refreshed quote and confirm again.');setQuote(null);return}
  lock.current=true;setBusy(true);setError('');setQuoteNotice('');const saved=quote,id=saved.quote.id,account=p.owner
  const isCurrent=()=>{if(!mounted.current||owner.current!==account)throw Error('Your Pocket account changed.')}
  const wallet=saved.quote.walletAddress
  const otherTransfers=readPocketOperations(account).filter(r=>{
   const q=r.pending.quote
   if(r.kind!=='bridge'||q.id===id||q.source!==selection.source||!q.walletAddress||sourceReleased(r))return false
   return selection.source==='solana'?q.walletAddress===wallet:q.walletAddress.toLowerCase()===wallet.toLowerCase()
  }).map(r=>r.id)
  const blockWallet=()=>{blockingIds.current=otherTransfers;setBlockedWallet(account+':'+selection.source)}
  beginPocketOperation(account,id)
  let dispatched=false,prepared=false
  try{
   const approval=takePocketPaymentApproval();if(!approval)throw Error('Confirm with your PIN or fingerprint.')
   const session=selection.source==='solana'?await p.getSolanaSession(saved.quote.walletAddress):auth.current
   isCurrent()
   const combined=saved.quote.execution==='circle'
   if(combined){save({...saved,preparingApproval:true});dispatched=true}
   const ready=await api({action:'prepare',quoteToken:saved.quoteToken,circleUserToken:session?.userToken,dispatch:combined},approval.token)
   if(!samePocketBridgeOperationRoute(saved.quote,ready.quote)||ready.quote.total!==saved.quote.total||ready.quote.amount!==saved.quote.amount||ready.quote.receive!==saved.quote.receive)throw Error('Bridge details changed. Review again.')
   prepared=ready.status==='prepared'||combined;if(!prepared)throw Error('This bridge is already tracked. Check Activity.')
   isCurrent()
   if(!combined&&saved.quote.expiresAt<=Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS)throw Error('No bridge was sent. Review a refreshed quote and confirm again.')
   let authorization=''
   if(saved.quote.execution==='privy'){
    const request=ready.request
    const chainId=({bsc:56,xlayer:196,celo:42220} as Partial<Record<typeof selection.source,number>>)[selection.source]
    if(!chainId||request?.method!=='POST'||request?.body?.method!=='wallet_sendCalls'||request?.body?.caip2!=='eip155:'+chainId||request?.headers?.['privy-idempotency-key']!==id||request?.headers?.['privy-request-expiry']!==String(saved.quote.expiresAt))throw Error('Bridge signing details changed.')
    authorization=(await generateAuthorizationSignature(structuredClone(request))).signature
   }
   isCurrent();if(!combined&&saved.quote.expiresAt<=Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS)throw Error('No bridge was sent. Review a refreshed quote and confirm again.');save({...saved,preparingApproval:saved.quote.execution==='circle'});dispatched=true
   const submitted=combined?ready:await api({action:'submit',quoteToken:saved.quoteToken,circleUserToken:session?.userToken,authorization})
   const terminal=['completed','failed','refunded','not_submitted','cancelled'].includes(submitted.status)
   const next=save({...saved,...submitted,preparingApproval:!terminal&&saved.quote.execution==='circle'},terminal?submitted.status:'processing')
   if(saved.quote.execution==='circle'||saved.quote.execution==='privy')p.onTracked(next)
   if(terminal)return
   if(saved.quote.execution==='privy'||submitted.txHash)return
   if(!submitted.challengeId||!session)throw Error('Your bridge is tracked in Activity while confirmation is checked.')
   if(selection.source==='solana'){
    const signedTransaction=await executeCircleNativeSolanaChallenge({session:session as SolanaEmailSession,challengeId:submitted.challengeId,amount:saved.quote.amount,totalAmount:saved.quote.total,recipient:saved.quote.destinationAddress,purpose:'bridge',asset:selection.from as 'SOL'|'USDC'|'USDT'})
    isCurrent();const signed=save({...next,signedTransaction,approvalCompleted:true,preparingApproval:false})
    const result=await api({action:'signed',quoteToken:saved.quoteToken,signedTransaction});save({...signed,...result})
   }else{
    const result=await executeCircleEvmEmailChallenge({session:session as CircleEvmEmailSession,challengeId:submitted.challengeId,approval:{asset:selection.from as 'USDC'|'USDT'|'ETH'|'EURC',amount:saved.quote.amount,totalAmount:saved.quote.total,purpose:'bridge'},pendingMessage:'Your bridge is tracked in Activity.'})
    isCurrent();save({...next,approvalCompleted:true,preparingApproval:false,...(result.transactionHash?{txHash:result.transactionHash}:{})})
   }
  }catch(e){
   const walletPending=(e as Error&{code?:string}).code==='wallet_action_pending'
   const feeChanged=(e as Error&{code?:string}).code==='cross_bridge_fee_changed'||/^Bridge fee changed\./.test((e as Error).message)
   const reprice=()=>{rejectedReview.current=saved.quote;p.onRequote?.(id);currentPending.current=null;setPending(null);setQuote(null);setError('');setQuoteNotice('');setRefresh(n=>n+1)}
   if(walletPending&&!dispatched&&owner.current===account)blockWallet()
   else if(feeChanged&&!prepared&&!dispatched&&owner.current===account)reprice()
   else if(owner.current===account&&!dispatched){setError((e as Error).message);if(saved.quote.expiresAt<=Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS)setQuote(null)}
   if(dispatched&&owner.current===account){
    // A failed HTTP response is not proof of failure. Check the reservation;
    // only an atomic cancellation of an unsigned preparation proves no send.
    try{
     let observed=await api({action:'status',quoteToken:saved.quoteToken})
     if(observed.status==='prepared')observed=await api({action:'cancel',quoteToken:saved.quoteToken})
     const failedApproval={...saved,...currentPending.current,submissionError:(e as Error).message,submissionErrorCode:(e as Error&{code?:string}).code};const state=['cancelled','not_submitted','completed','failed','refunded'].includes(observed.status)?observed.status:crossBridgeAwaitsApproval(failedApproval,observed)?'awaiting_approval':saved.quote.execution==='circle'&&!failedApproval.approvalCompleted&&!failedApproval.txHash?'needs_review':'processing'
     const canReprice=(feeChanged||walletPending)&&['cancelled','not_submitted'].includes(state)&&!observed.txHash&&!currentPending.current?.txHash&&!currentPending.current?.approvalCompleted&&!currentPending.current?.signedTransaction
     if(canReprice){
      const cancelled={...saved,...currentPending.current,...observed}
      if(walletPending){
       currentPending.current=null;setPending(null);blockWallet()
      }else reprice()
      trackPocketOperation(account,'bridge',cancelled,state)
     }else{save({...saved,...currentPending.current,...observed,preparingApproval:false,submissionError:(e as Error).message,submissionErrorCode:(e as Error&{code?:string}).code},state);p.onTracked(currentPending.current)}
    }catch{
     // Losing the status response must not erase a failed approval or imply a send.
     if(owner.current===account){
      const failed={...saved,...currentPending.current,preparingApproval:false,submissionError:(e as Error).message,submissionErrorCode:(e as Error&{code?:string}).code}
      const state=crossBridgeAwaitsApproval(failed,{status:'pending'})?'awaiting_approval':failed.quote.execution==='circle'&&!failed.approvalCompleted&&!failed.signedTransaction&&!failed.txHash?'needs_review':'processing'
      save(failed,state);p.onTracked(currentPending.current)
     }
    }
   }
   if(prepared&&!dispatched){try{await api({action:'cancel',quoteToken:saved.quoteToken})}catch{/* The server still has only an unsigned preparation. */}}
  }finally{lock.current=false;setBusy(false);endPocketOperation(account,id);void Promise.allSettled([p.refresh(),bsc.refresh()])}
 }
 const baseCngnLoading=baseCngn.loading||baseCngn.quantity===undefined&&!baseCngn.unavailable,celoCngnLoading=celoHoldings.loading||!celoHoldings.address&&!celoHoldings.unavailable
 return <PocketCrossBridgeForm insufficientFunds={(insufficient||feeShortfall?.key===key&&feeShortfall.amount===amount)&&!routeUnavailable} reviewDisabled={belowMinimum||priceOnly||!quote} previewUsdValue={pricePreview?.key===key&&pricePreview.amount===amount?pricePreview.receiveUsdValue:undefined} previewPending={quoting&&!belowMinimum&&priceOnly&&Number(amount)>0&&!error&&!routeUnavailable} pricePreview={pricePreview?.key===key && pricePreview.amount===amount && pricePreview.expiresAt>Date.now()?pricePreview.receive:undefined} lockDestination={!!p.fixedDestination} holdingLoading={(selection.source==='celo'||selection.destination==='celo')&&celoHoldings.loading} holding={(network,asset)=>{if(network==='bsc'){const row=bsc.holdings.find(h=>h.symbol===asset);return row?.known&&!row.stale?row.quantity:undefined}if(network==='base'&&asset==='cNGN')return baseCngn.unavailable?undefined:baseCngn.quantity;if(network==='celo')return celoHoldings.values[asset];return p.balance(network,asset)}} holdingStatus={(network,asset)=>asset==='cNGN'&&network==='base'?{loading:baseCngnLoading,unavailable:baseCngn.unavailable}:asset==='cNGN'&&network==='celo'?{loading:celoCngnLoading,unavailable:celoHoldings.unavailable||celoHoldings.unavailableAssets.includes(asset)}:undefined} selection={selection} onSelection={s=>{if(lock.current||pending||p.fixedDestination&&(s.destination!==p.fixedDestination.network||s.to!==p.fixedDestination.asset))return;setQuoteNotice('');rejectedReview.current=null;maximumSelected.current=false;version.current++;setQuoting(false);setBlockedWallet('');setSelection(s);setAmount('');setQuote(null);setError('');setRouteUnavailable(false)}} onSameNetwork={p.onSameNetwork} onArc={side=>p.onArc(side,selection)} amount={amount} onAmount={changeAmount} balance={available} displayBalance={selection.source==='bsc'&&held?.known?held.quantity:selection.source==='base'&&selection.from==='cNGN'?baseCngn.quantity:selection.source==='celo'&&celoHoldings.address?celoHoldings.values[selection.from]:p.displayBalance?.(selection.source,selection.from)} displayHolding={(network,asset)=>network==='base'&&asset==='cNGN'?baseCngn.quantity:network==='celo'&&celoHoldings.address?celoHoldings.values[asset]:p.displayBalance?.(network,asset)} balanceUnavailable={available===undefined&&!((selection.source==='base'&&selection.from==='cNGN'&&baseCngnLoading)||(selection.source==='celo'&&selection.from==='cNGN'&&celoCngnLoading))} balanceLoading={selection.source==='bsc'?bsc.busy:selection.source==='base'&&selection.from==='cNGN'?baseCngnLoading:selection.source==='celo'?celoHoldings.loading:p.balanceLoading} balanceFailed={selection.source==='bsc'?!!bsc.unavailable:selection.source==='base'&&selection.from==='cNGN'?baseCngn.unavailable:selection.source==='celo'?celoHoldings.unavailable:p.balanceFailed} onMax={()=>void requestQuote(true)} maxDisabled={available===undefined||busy||!!pending} quote={quote?.quote} routeUnavailable={routeUnavailable} maxLoading={quoting&&maximumSelected.current} quoteLoading={quoting} disabled={busy||!!pending} processing={busy} feedback={belowMinimum||error===SWAP_MINIMUM_MESSAGE?'Minimum amount is $1.00.':walletBlocked?'Your previous transfer is still confirming. Check Activity.':routeUnavailable?'No route available for this amount.':insufficient?'Insufficient funds.':error||(returnPreviewOnly&&Number(amount)>0?'Preview only.':quoteNotice)} onCancel={cancel} onRefresh={walletBlocked?undefined:()=>{setQuote(null);setRefresh(n=>n+1)}}>
  {walletBlocked?<button type="button" className="pocket-cta-primary w-full" onClick={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.activity)}>View activity</button>:<PocketSlideAction onApprovalBusyChange={setApprovalBusy} onPrepare={async()=>{if(!quote||quote.quote.expiresAt<=Date.now()+POCKET_BRIDGE_SUBMISSION_WINDOW_MS){setQuote(null);setError('Review a refreshed quote before confirming.');throw Error('Quote expired.')}}} status={busy?'pending':pending?'submitted':'idle'} disabled={busy||!!pending||quoting||!quote||quote.quote.expiresAt<=Date.now()} onConfirm={execute} labels={stocks?{idle:'Confirm funding',pending:'Confirming',submitted:'Confirming'}:{idle:p.onSameNetwork?'Confirm conversion':'Confirm bridge',pending:p.onSameNetwork?'Confirming conversion':'Preparing bridge',submitted:p.onSameNetwork?'Converting':'Bridging'}}/>}
 </PocketCrossBridgeForm>
}
