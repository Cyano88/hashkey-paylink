import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import { POCKET_BRIDGE_QUOTE_DEBOUNCE_MS } from '../lib/pocketBridgeQuoteTiming'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {pocketPricingMessage} from '../lib/pocketPricingMessage'
import usePocketQuoteExpired from '../hooks/usePocketQuoteExpired'
import {LIFI_DESTINATIONS,type OutboundDestination} from '../lib/pocketLifiOutbound'
import {POCKET_XLAYER_MINIMUM_AMOUNT} from '../lib/pocketXLayerMinimum'
import {useEffect,useRef,useState} from 'react'
import {formatUnits,parseUnits,type Address} from 'viem'
import PocketBridgeForm from './PocketBridgeForm'
import PocketSlideAction from './PocketSlideAction'
import {quoteOutboundBridge,type OutboundBridgeReview} from '../api/pocketOutboundBridge'
import {SponsoredTransferNotSubmitted} from '../lib/pocketSponsoredRequest'
import {beginPocketOperation,endPocketOperation,readPocketOperations,trackPocketOperation,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import {POCKET_BRIDGE_NETWORKS,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import type usePocketStockWallet from '../hooks/usePocketStockWallet'
type Props={fundingError?:string;cashFunding?:boolean;sourceOptions?:Array<{value:string;label:string}>;onPrepared?(pending:any):void;initialDestination?:OutboundDestination;onReverse?(network:OutboundDestination):void;owner:string;asset:'USDC'|'USDT';wallet:ReturnType<typeof usePocketStockWallet>;getAccessToken():Promise<string|null>;ensureWallet(network:OutboundDestination):Promise<{address:string}|null>;onSource(network:string):void;onBusyChange(value:boolean):void;onTracked(id:string,asset?:'USDC'|'USDT'):void;refresh():Promise<unknown>}
export default function PocketOutboundBridgePanel(p:Props){
 const [cancelled,setCancelled]=useState(false)
 const [network,setNetwork]=useState<OutboundDestination>(p.initialDestination||'base')
 const [amount,setAmount]=useState(''),[review,setReview]=useState<OutboundBridgeReview|null>(null),[quoting,setQuoting]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[generation,refreshQuote]=useState(0),[pending,setPending]=useState<any>(null)
 const [displayReview,setDisplayReview]=useState<{scope:string;asset:string;network:OutboundDestination;amount:string;review:OutboundBridgeReview}|null>(null)
 const maxRoute=useRef('');const maxRequested=useRef(false),retainedMax=useRef('')
 const version=useRef(0),scope=useRef(p.owner+':'+p.wallet.address),mounted=useRef(true),locked=useRef(false),active=useRef<string|null>(null)
 scope.current=p.owner+':'+p.wallet.address
 if(maxRequested.current&&maxRoute.current!==(scope.current+'|'+p.asset+'|'+network))maxRequested.current=false
 const current=(key:string)=>mounted.current&&scope.current===key
 const units=p.wallet.balanceStale?undefined:p.asset==='USDC'?p.wallet.snapshot?.cash:p.wallet.snapshot?.usdt
 const balance=units==null?undefined:Number(formatUnits(units,6))
 const principalShortfall=units!=null&&/^\d+(\.\d{1,6})?$/.test(amount)&&parseUnits(amount,6)>units
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;version.current++}},[])
 useEffect(()=>{p.onBusyChange(busy);return()=>p.onBusyChange(false)},[busy,p.onBusyChange])
 useEffect(()=>{
  const load=()=>{
   const records=readPocketOperations(p.owner).filter(r=>r.kind==='bridge'&&r.pending.quote.source==='xlayer'&&r.pending.quote.execution==='privy'&&r.pending.quote.walletAddress?.toLowerCase()===p.wallet.address?.toLowerCase())
   const finished=records.find(r=>r.pending.quote.id===active.current&&['completed','failed','refunded','cancelled','not_submitted'].includes(r.state))
   if(finished){active.current=null;version.current++;setAmount('');setReview(null);setError('');setQuoting(false);if(!['cancelled','not_submitted'].includes(finished.state))p.onTracked(finished.pending.quote.id,finished.pending.quote.asset);void p.wallet.refresh();void p.refresh()}
   setPending(records.find(r=>!['completed','failed','refunded','cancelled','not_submitted'].includes(r.state)&&(p.cashFunding||r.pending.quote.id===active.current||!r.pending.txHash&&!r.pending.approvalCompleted&&!r.pending.sourceConfirmed))?.pending||null)
  }
  load();window.addEventListener(POCKET_OPERATIONS_UPDATED,load);return()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,load)
 },[p.owner,p.wallet.address])
 useEffect(()=>{
  if(retainedMax.current===scope.current+'|'+p.asset+'|'+network+'|'+amount){retainedMax.current='';return}
  const n=++version.current,key=scope.current;setReview(null);setError('');setQuoting(false)
  if(busy||pending||!p.wallet.address||!/^\d+(\.\d{1,6})?$/.test(amount)||Number(amount)<POCKET_XLAYER_MINIMUM_AMOUNT)return
  setQuoting(true)
  const timer=setTimeout(()=>void(async()=>{
   try{
    const destination=await p.ensureWallet(network);if(!destination)throw Error('Open your '+pocketBridgeNetworkLabel(network)+' wallet to continue.')
    if(n!==version.current||!current(key))return
    const request=(value:string)=>quoteOutboundBridge({owner:p.wallet.address!,destination:destination.address,asset:p.asset,amount:value,network,...(p.cashFunding?{cashPurpose:'cash' as const}:{})},p.getAccessToken)
    const isMax=maxRequested.current,next=isMax?await pocketBridgeMax(formatUnits(units!,6),6,request,()=>n===version.current&&current(key)):await request(amount)
    if(n===version.current&&current(key)){if(isMax&&next.quote.amount!==amount){retainedMax.current=key+'|'+p.asset+'|'+network+'|'+next.quote.amount;setAmount(next.quote.amount)}setReview(next);setDisplayReview({scope:key,asset:p.asset,network,amount:next.quote.amount,review:next})}
   }catch(e){if(n===version.current&&current(key))setError((e as Error).message)}finally{if(n===version.current&&current(key))setQuoting(false)}
  })(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
  return()=>{clearTimeout(timer);version.current++}
 },[network,amount,p.asset,p.owner,p.wallet.address,generation,pending?.quote.id,busy,principalShortfall])

 const change=(value:string)=>{maxRequested.current=false;retainedMax.current='';if(value===amount)return;version.current++;setReview(null);setError('');setAmount(value)}
 // The Privy wallet hook owns preparation and PIN approval; do not run the registered Circle form preparer.
 const prepareOutbound=async()=>{if(review&&review.quote.expiresAt<=Date.now()){refreshQuote(n=>n+1);throw Error('Review refreshed quote')}}
 async function submit(){
  if(locked.current||quoting||!review||pending)return
  if(review.quote.expiresAt<=Date.now()){refreshQuote(n=>n+1);return}
  let approved=structuredClone(review),saved={quote:approved.quote,quoteToken:approved.quoteToken};const key=scope.current,owner=p.owner
  setCancelled(false);locked.current=true;setBusy(true);setError('');let persisted=false
  try{
   const result=await p.wallet.bridgeOutbound(approved,(fresh)=>{
    if(fresh){approved=fresh;saved={quote:fresh.quote,quoteToken:fresh.quoteToken}}
    if(!current(key))throw Error('Your Pocket account changed.')
    beginPocketOperation(owner,approved.quote.id)
    try{trackPocketOperation(owner,'bridge',saved);persisted=true;active.current=approved.quote.id;p.onPrepared?.(saved)}catch(e){endPocketOperation(owner,approved.quote.id);throw e}
   })
   if(persisted&&result.hash)trackPocketOperation(owner,'bridge',{...saved,txHash:result.hash})
   if(current(key)){p.onTracked(saved.quote.id,p.asset);setAmount('')}
  }catch(e){
   if(!persisted&&isPocketApprovalCancelled(e)){setCancelled(true);setAmount('');setDisplayReview(null);setError('');return}
   if(persisted&&e instanceof SponsoredTransferNotSubmitted){active.current=null;trackPocketOperation(owner,'bridge',saved,'not_submitted')}
   if(current(key))setError((e as Error).message)
  }finally{endPocketOperation(owner,approved.quote.id);locked.current=false;if(current(key)){setBusy(false);setReview(null)}}
 }
 const expired=usePocketQuoteExpired(review?.quote.expiresAt)
 const previousQuote=displayReview?.scope===scope.current&&displayReview.asset===p.asset&&displayReview.network===network&&displayReview.amount===amount?displayReview.review.quote:null
 const shortfall=principalShortfall||(!!review&&units!=null&&parseUnits(review.quote.total,6)>units),q=pending?.quote||review?.quote||previousQuote
 return <PocketBridgeForm cashFunding={p.cashFunding} compact={p.cashFunding} onReverse={!p.cashFunding&&p.onReverse?()=>p.onReverse!(network):undefined} processing={!!pending} cancelled={cancelled} reviewSheet reviewBusy={busy} feedback={p.fundingError||error} onRefresh={()=>{setReview(null);setDisplayReview(null);refreshQuote(n=>n+1)}} exactQuoteAmounts asset={pending?.quote.asset||p.asset} source="xlayer" destination={pending?.quote.destination||network} sources={p.sourceOptions||[{value:'xlayer',label:'X Layer'},...POCKET_BRIDGE_NETWORKS.filter(n=>p.asset==='USDC'||n!=='arc').map(value=>({value,label:pocketBridgeNetworkLabel(value)}))]} destinations={(p.cashFunding?['base']:POCKET_BRIDGE_NETWORKS.filter(n=>p.asset==='USDC'||n!=='arc')).map(value=>({value,label:p.cashFunding?'Cash balance':pocketBridgeNetworkLabel(value as OutboundDestination)}))} onSource={p.onSource} onDestination={value=>{if(value===network)return;version.current++;setReview(null);setDisplayReview(null);setAmount('');setError('');setNetwork(value as OutboundDestination)}} disabled={busy||!!pending} amount={pending?.quote.amount||amount} onAmount={change} balance={balance} maxDisabled={units==null} onMax={()=>{if(units==null)return;maxRequested.current=true;maxRoute.current=scope.current+'|'+p.asset+'|'+network;retainedMax.current='';version.current++;setReview(null);setDisplayReview(null);setError('');setAmount(formatUnits(units,6));refreshQuote(n=>n+1)}} quote={q} maxLoading={quoting&&maxRequested.current} quoteLoading={quoting} amountHint={shortfall?'Insufficient funds':!pending&&Number(amount)>0&&Number(amount)<POCKET_XLAYER_MINIMUM_AMOUNT?'Minimum '+POCKET_XLAYER_MINIMUM_AMOUNT+' '+p.asset:undefined}>
  {pending&&active.current!==pending.quote.id?<button className="pocket-cta-primary w-full" onClick={()=>p.onTracked(pending.quote.id,pending.quote.asset)}>{p.cashFunding?'View top-up':'Continue bridge'}</button>:error&&!review&&!quoting&&!pending?<button className="pocket-cta-primary w-full" onClick={()=>refreshQuote(n=>n+1)}>Continue</button>:<PocketSlideAction approvalRequired={false} onPrepare={prepareOutbound} status={busy?'pending':pending?'submitted':'idle'} loadingContent={quoting} disabled={busy||quoting||!!pending||!review||shortfall||balance===undefined} onConfirm={()=>void submit()} labels={{idle:expired?'Continue':(p.cashFunding?'Confirm top-up':'Confirm bridge'),disabled:shortfall?'Insufficient balance':quoting?'Updating amount':!amount?'Enter bridge amount':'Amount unavailable',pending:p.cashFunding?confirmingCashTopUp:'Preparing bridge',submitted:p.cashFunding?confirmingCashTopUp:'Bridging '+p.asset,successful:p.cashFunding?'Added to cash balance':'Bridge successful'}}/>}
 </PocketBridgeForm>
}
