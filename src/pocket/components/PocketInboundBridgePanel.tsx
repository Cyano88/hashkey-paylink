import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
import {useEffect,useRef,useState} from 'react'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import {signCircleSolanaTransaction,type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {bscBridgeRequest} from './PocketBscBridgePanel'
import {xlayerBridgeRequest} from './PocketXLayerBridgePanel'
import {beginPocketOperation,endPocketOperation,trackPocketOperation,readPocketOperations,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {POCKET_BRIDGE_NETWORKS,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import {POCKET_BRIDGE_QUOTE_DEBOUNCE_MS} from '../lib/pocketBridgeQuoteTiming'
import type {PocketBridgeNetwork} from '../api/pocketBridgeClient'
import PocketBridgeForm from './PocketBridgeForm'
import PocketSlideAction from './PocketSlideAction'

type Props={onReverse?():void;externalDestinations?:Array<'bsc'|'xlayer'>;owner:string;source:PocketBridgeNetwork;destination:'bsc'|'xlayer';asset:'USDC'|'USDT';balance?:number;getAccessToken():Promise<string|null>;ensureWallet(network:PocketBridgeNetwork):Promise<{address:string}|null>;getSession(network:Exclude<PocketBridgeNetwork,'solana'>,address:string):Promise<CircleEvmEmailSession>;getSolanaSession(address:string):Promise<SolanaEmailSession>;onSource(network:PocketBridgeNetwork):void;onDestination(network:string):void;onBusyChange(busy:boolean):void;onTracked(id:string):void;refresh():Promise<unknown>}
export default function PocketInboundBridgePanel(p:Props){
 const [amount,setAmount]=useState(''),[quote,setQuote]=useState<any>(null),[pending,setPending]=useState<any>(null),[busy,setBusy]=useState(false),[preparing,setPreparing]=useState(false),[quoting,setQuoting]=useState(false),[error,setError]=useState(''),[cancelled,setCancelled]=useState(false),[refresh,setRefresh]=useState(0)
 const maxRoute=useRef('');const maxRequested=useRef(false),retainedMax=useRef('')
 const version=useRef(0),lock=useRef(false),mounted=useRef(true),active=useRef(''),session=useRef<CircleEvmEmailSession|null>(null)
 if(maxRequested.current&&maxRoute.current!==(p.owner+'|'+p.source+'|'+p.destination+'|'+p.asset))maxRequested.current=false
 const request=(body?:Record<string,unknown>)=>p.destination==='bsc'?bscBridgeRequest(p.getAccessToken,'base',body):xlayerBridgeRequest(p.getAccessToken,body)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;version.current++}},[])
 useEffect(()=>{p.onBusyChange(busy||preparing);return()=>p.onBusyChange(false)},[busy,preparing,p.onBusyChange])
 useEffect(()=>{const load=()=>{const rows=readPocketOperations(p.owner).filter(r=>r.kind==='bridge'&&r.pending.quote.rail===p.destination&&r.pending.quote.source===p.source);const done=rows.find(r=>r.pending.quote.id===active.current&&['completed','failed','refunded','cancelled','not_submitted'].includes(r.state));if(done){active.current='';if(!['cancelled','not_submitted'].includes(done.state))p.onTracked(done.pending.quote.id);void p.refresh()};setPending(rows.find(r=>!['completed','failed','refunded','cancelled','not_submitted'].includes(r.state)&&(r.pending.quote.id===active.current||!r.pending.txHash&&!r.pending.approvalCompleted&&!r.pending.sourceConfirmed))?.pending||null)};load();window.addEventListener(POCKET_OPERATIONS_UPDATED,load);return()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,load)},[p.owner,p.source,p.destination])
 useEffect(()=>{
  if(retainedMax.current===p.owner+'|'+p.source+'|'+p.destination+'|'+p.asset+'|'+amount){retainedMax.current='';return}
  const n=++version.current;setQuote(null);session.current=null;setError('');setQuoting(false)
  if(busy||pending||!/^\d+(\.\d{1,6})?$/.test(amount)||Number(amount)<=0)return
  setQuoting(true)
  const timer=setTimeout(()=>void(async()=>{try{
   const wallet=await p.ensureWallet(p.source);if(!wallet)throw Error('Open your source wallet to continue.')
   if(n!==version.current||!mounted.current)return
   const auth=p.source==='solana'?null:await p.getSession(p.source,wallet.address)
   if(n!==version.current||!mounted.current)return
   const fetchQuote=(value:string)=>request({action:'quote',source:p.source,destination:p.destination,asset:p.asset,amount:value,...(auth?{circleUserToken:auth.userToken}:{})})
   const isMax=maxRequested.current,data=isMax?await pocketBridgeMax(p.balance!,6,fetchQuote,()=>n===version.current&&mounted.current):await fetchQuote(amount)
   if(n===version.current&&mounted.current){session.current=auth;if(isMax&&data.quote.amount!==amount){retainedMax.current=p.owner+'|'+p.source+'|'+p.destination+'|'+p.asset+'|'+data.quote.amount;setAmount(data.quote.amount)}setQuote(data)}
  }catch(e){if(n===version.current&&mounted.current)setError((e as Error).message)}finally{if(n===version.current&&mounted.current)setQuoting(false)}})(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
  return()=>{clearTimeout(timer);version.current++}
 },[amount,p.source,p.destination,p.asset,p.owner,refresh,pending?.quote.id])
 const change=(value:string)=>{maxRequested.current=false;retainedMax.current='';version.current++;setQuote(null);setError('');setCancelled(false);setAmount(value)}
 async function execute(){
  if(lock.current||!quote?.sufficientBalance)return
  lock.current=true;setBusy(true);setError('');setCancelled(false)
  let saved={quote:quote.quote,quoteToken:quote.quoteToken} as any,signed=false
  const owner=p.owner;beginPocketOperation(owner,saved.quote.id);active.current=saved.quote.id;trackPocketOperation(owner,'bridge',saved)
  try{
   if(p.source==='solana'){
    const auth=await p.getSolanaSession(saved.quote.walletAddress),accessToken=await p.getAccessToken()
    if(!accessToken)throw Error('Sign in to continue.')
    const prepared=await request({action:'execute',quoteToken:saved.quoteToken})
    if(!mounted.current)return
    const transaction=await signCircleSolanaTransaction({session:auth,rawTransaction:prepared.transaction,memo:'Pocket '+p.asset+' bridge',bridge:{asset:p.asset,bridgeId:prepared.bridgeId,destination:p.destination,destinationAddress:saved.quote.destinationAddress,amount:saved.quote.amount,totalAmount:saved.quote.total,accessToken}})
    signed=true;saved={...saved,signedTransaction:transaction,approvalCompleted:true};trackPocketOperation(owner,'bridge',saved)
    // Persist signed bytes before submission so recovery reuses the same transaction.
    const result=await request({action:'submit',quoteToken:saved.quoteToken,transaction})
    saved={...saved,...(result.txHash?{txHash:result.txHash}:{})};trackPocketOperation(owner,'bridge',saved)
   }else{
    const auth=session.current;if(!auth)throw Error('Unlock your source wallet.')
    const result=await request({action:'execute',quoteToken:saved.quoteToken,circleUserToken:auth.userToken})
    if(!result.challengeId)throw Error('Your bridge remains saved for review.')
    saved={...saved,challengeId:result.challengeId};trackPocketOperation(owner,'bridge',saved)
    const approval=await executeCircleEvmEmailChallenge({session:auth,challengeId:result.challengeId,approval:{asset:p.asset,amount:saved.quote.amount,totalAmount:saved.quote.total,purpose:'bridge'},pendingMessage:'Your bridge is saved. We will update it automatically.'})
    trackPocketOperation(owner,'bridge',{...saved,approvalCompleted:true,...(approval.transactionHash?{txHash:approval.transactionHash}:{})})
   }
   if(mounted.current){p.onTracked(saved.quote.id);setAmount('');setQuote(null)}
  }catch(e){
   if(!signed&&isPocketApprovalCancelled(e)){
    let cancelled=p.source==='solana'
    if(!cancelled)try{const r=await request({action:'cancel',quoteToken:saved.quoteToken,circleUserToken:session.current?.userToken});cancelled=!r.txHash&&['awaiting_approval','not_submitted'].includes(r.status)}catch{}
    if(cancelled){trackPocketOperation(owner,'bridge',saved,'cancelled');active.current='';if(mounted.current){setCancelled(true);setAmount('');setQuote(null)}return}
   }
   if(mounted.current)setError((e as Error).message)
  }finally{endPocketOperation(owner,saved.quote.id);lock.current=false;if(mounted.current)setBusy(false)}
 }
 const shortfall=p.balance!==undefined&&Number(amount)>p.balance||quote?.sufficientBalance===false
 return <PocketBridgeForm onCancel={async()=>{if(await cancelPocketBridge(p.owner,pending,p.getAccessToken)){change('');setPending(null);setCancelled(true)}}} onReverse={p.onReverse} reviewSheet processing={!!pending} reviewBusy={busy||preparing} cancelled={cancelled} asset={p.asset} source={p.source} destination={p.destination} sources={POCKET_BRIDGE_NETWORKS.filter(n=>p.asset==='USDC'||n!=='arc').map(value=>({value,label:pocketBridgeNetworkLabel(value)}))} destinations={[...POCKET_BRIDGE_NETWORKS.filter(n=>n!==p.source&&(p.asset==='USDC'||n!=='arc')),...(p.externalDestinations||[p.destination])].map(value=>({value,label:pocketBridgeNetworkLabel(value)}))} onSource={n=>p.onSource(n as PocketBridgeNetwork)} onDestination={p.onDestination} disabled={busy||preparing||!!pending} balance={p.balance} amount={pending?.quote.amount||amount} onAmount={change} onMax={()=>{if(p.balance===undefined)return;maxRequested.current=true;maxRoute.current=p.owner+'|'+p.source+'|'+p.destination+'|'+p.asset;retainedMax.current='';version.current++;setQuote(null);setError('');setAmount(bridgeBalanceText(p.balance));setRefresh(n=>n+1)}} maxDisabled={p.balance===undefined} quote={pending?.quote||quote?.quote} maxLoading={quoting&&maxRequested.current} quoteLoading={quoting} feedback={error} amountHint={shortfall?'Insufficient funds':undefined} onRefresh={()=>setRefresh(n=>n+1)}>
 {pending&&active.current!==pending.quote.id?<button className="pocket-cta-primary w-full" onClick={()=>p.onTracked(pending.quote.id)}>Continue bridge</button>:<PocketSlideAction approvalRequired={false} onPrepare={async()=>{if(!quote||quote.quote.expiresAt<=Date.now()){setRefresh(n=>n+1);throw Error('Review the updated amount.')}}} onApprovalBusyChange={setPreparing} status={busy?'pending':pending?'submitted':'idle'} loadingContent={quoting} disabled={busy||preparing||quoting||!!pending||!quote?.sufficientBalance} onConfirm={()=>void execute()} labels={{idle:'Confirm bridge',disabled:'Continue',pending:'Preparing bridge',submitted:'Bridging '+p.asset,successful:'Bridge successful'}}/>}
 </PocketBridgeForm>
}
