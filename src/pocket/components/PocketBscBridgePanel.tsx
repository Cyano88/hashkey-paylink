import {confirmingCashTopUp} from '../lib/pocketCashTopUpStatus'
import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
﻿import {sameBridgeDestination,type PocketCircleBridgeNetwork} from '../lib/pocketBridgeDestination'
import {useEffect,useRef,useState} from 'react'
import {useAuthorizationSignature} from '@privy-io/react-auth'
import {parseUnits} from 'viem'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {bscOutboundRequest,type BscBridgeDestination} from '../lib/pocketBscOutboundBridge'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {beginPocketOperation,endPocketOperation,readPocketOperations,trackPocketOperation,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import {POCKET_BRIDGE_QUOTE_DEBOUNCE_MS} from '../lib/pocketBridgeQuoteTiming'
import {POCKET_BRIDGE_NETWORKS,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import {pocketApiUrl} from '../lib/pocketRoutes'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import PocketBridgeForm from './PocketBridgeForm'
import PocketSlideAction from './PocketSlideAction'
export async function bscBridgeRequest(getToken:()=>Promise<string|null>,source:'base'|'bsc',body?:Record<string,unknown>,approval?:string){
 const token=await getToken();if(!token)throw Error('Sign in again to continue.')
 const r=await fetch(pocketApiUrl('/api/pocket/'+(source==='bsc'?'bsc-outbound-bridge':'bsc-inbound-bridge')),{method:body?'POST':'GET',headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{}),...(approval?{'x-pocket-payment-approval':approval}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)})
 const data=await r.json();if(!r.ok||!data.ok)throw Object.assign(Error(typeof data.error==='string'?data.error:'Could not update this bridge.'),{status:r.status,code:data.code,maximumAmountUnits:data.maximumAmountUnits});return data
}
type Props={destination?:BscBridgeDestination;onDestination?(network:BscBridgeDestination):void;onReverse?():void;fundingError?:string;cashFunding?:boolean;sourceOptions?:Array<{value:string;label:string}>;onPrepared?(pending:any):void;owner:string;asset:'USDC'|'USDT';source:'base'|'bsc';walletAddress?:string;baseBalance?:number;getAccessToken():Promise<string|null>;ensureBase():Promise<{address:string}|null>;getSession(address:string):Promise<CircleEvmEmailSession>;onRoute(source:'base'|'bsc'):void;onOther(network:string,destination:boolean):void;onBusyChange(value:boolean):void;onTracked(id:string,asset:'USDC'|'USDT'):void;refresh():Promise<unknown>}
export default function PocketBscBridgePanel(p:Props){
 const balances=usePocketBscBalances(),{generateAuthorizationSignature}=useAuthorizationSignature()
 const [amount,setAmount]=useState(''),[quote,setQuote]=useState<any>(null),[pending,setPending]=useState<any>(null),[pendingState,setPendingState]=useState(''),[busy,setBusy]=useState(false),[preparing,setPreparing]=useState(false),[quoting,setQuoting]=useState(false),[error,setError]=useState(''),[cancelled,setCancelled]=useState(false),[refresh,setRefresh]=useState(0)
 const maxRoute=useRef('');const maxRequested=useRef(false),retainedMax=useRef('')
 const version=useRef(0),lock=useRef(false),mounted=useRef(true),scope=useRef(''),active=useRef(''),session=useRef<CircleEvmEmailSession|null>(null)
 scope.current=p.owner+':'+p.source+':'+p.asset+':'+p.walletAddress+':'+p.destination
 if(maxRequested.current&&maxRoute.current!==(scope.current))maxRequested.current=false
 const valid=(key:string)=>mounted.current&&scope.current===key
 const balance=p.source==='base'?p.baseBalance:balances.unavailable?undefined:balances.holdings.find(h=>h.symbol===p.asset&&h.known)?.quantity
 const destination=p.source==='base'?'bsc':p.destination||'base'
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;version.current++}},[])
 useEffect(()=>{p.onBusyChange(busy||preparing);return()=>p.onBusyChange(false)},[busy,preparing,p.onBusyChange])
 useEffect(()=>{const load=()=>{const rows=readPocketOperations(p.owner).filter(r=>r.kind==='bridge'&&r.pending.quote.rail==='bsc'&&r.pending.quote.source===p.source);const done=rows.find(r=>r.pending.quote.id===active.current&&['completed','failed','refunded','cancelled','not_submitted'].includes(r.state));if(done){active.current='';setAmount('');setQuote(null);if(!['cancelled','not_submitted'].includes(done.state))p.onTracked(done.pending.quote.id,done.pending.quote.asset);void balances.refresh();void p.refresh()};const saved=rows.find(r=>!['completed','failed','refunded','cancelled','not_submitted'].includes(r.state)&&(p.cashFunding||r.pending.quote.id===active.current||!r.pending.txHash&&!r.pending.approvalCompleted&&!r.pending.sourceConfirmed));setPending(saved?.pending||null);setPendingState(saved?.state||'')};load();window.addEventListener(POCKET_OPERATIONS_UPDATED,load);return()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,load)},[p.owner,p.source])
 useEffect(()=>{if(retainedMax.current===scope.current+'|'+amount){retainedMax.current='';return}const n=++version.current,key=scope.current;setQuote(null);setError('');setQuoting(false);if(busy||pending||!/^\d+(\.\d{1,6})?$/.test(amount)||Number(amount)<=0)return;setQuoting(true);const timer=setTimeout(()=>void(async()=>{try{const base=await p.ensureBase();if(!base)throw Error('Open your destination wallet to continue.');if(n!==version.current||!valid(key))return;const auth=p.source==='base'?await p.getSession(base.address):null;if(n!==version.current||!valid(key))return;session.current=auth;const request=(value:string)=>bscBridgeRequest(p.getAccessToken,p.source,{action:'quote',...(p.cashFunding?{purpose:'cash'}:{}),source:p.source,destination,asset:p.asset,amount:value,...(auth?{circleUserToken:auth.userToken}:{})});const isMax=maxRequested.current;const data=isMax?await pocketBridgeMax(balance!,p.source==='bsc'?18:6,request,()=>n===version.current&&valid(key)):await request(amount);if(n===version.current&&valid(key)){if(isMax&&data.quote.amount!==amount){retainedMax.current=key+'|'+data.quote.amount;setAmount(data.quote.amount)}setQuote(data)}}catch(e){if(n===version.current&&valid(key))setError((e as Error).message)}finally{if(n===version.current&&valid(key))setQuoting(false)}})(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS);return()=>{clearTimeout(timer);version.current++}},[amount,p.source,p.destination,p.asset,p.owner,refresh,pending?.quote.id])
 const change=(s:string)=>{maxRequested.current=false;retainedMax.current='';if(s===amount)return;version.current++;setQuote(null);setError('');setAmount(s)}
 async function prepare(){if(!quote||quote.quote.expiresAt<=Date.now()){setRefresh(n=>n+1);throw Error('Review the updated amount.')}}
 async function execute(){
  if(lock.current||!quote||!quote.sufficientBalance)return;const key=scope.current,owner=p.owner,saved={quote:quote.quote,quoteToken:quote.quoteToken};let persisted=false,prepared=false,dispatched=false
  lock.current=true;setBusy(true);setCancelled(false);setError('')
  const persist=()=>{if(!valid(key))throw Error('Your Pocket account changed.');beginPocketOperation(owner,saved.quote.id);trackPocketOperation(owner,'bridge',saved);persisted=true;active.current=saved.quote.id;p.onPrepared?.(saved)}
  try{
   if(p.source==='base'){
    persist();const auth=session.current;if(!auth)throw Error('Unlock your Base wallet.')
    const r=await bscBridgeRequest(p.getAccessToken,'base',{action:'execute',quoteToken:saved.quoteToken,circleUserToken:auth.userToken});dispatched=true
    if(!r.challengeId)throw Error('Your bridge remains saved for review.')
    trackPocketOperation(owner,'bridge',{...saved,challengeId:r.challengeId})
    const a=await executeCircleEvmEmailChallenge({session:auth,challengeId:r.challengeId,approval:{asset:p.asset,amount:saved.quote.amount,totalAmount:saved.quote.total,purpose:'bridge'},pendingMessage:'Your bridge is saved. We will update it automatically.'})
    trackPocketOperation(owner,'bridge',{...saved,challengeId:r.challengeId,approvalCompleted:true,...(a.transactionHash?{txHash:a.transactionHash}:{})})
   }else{
    const approval=takePocketPaymentApproval();if(!approval)throw Error('Confirm with your PIN or fingerprint.')
    const ready=await bscBridgeRequest(p.getAccessToken,'bsc',{action:'prepare',quoteToken:saved.quoteToken},approval.token);prepared=ready.status==='prepared'
    if(!prepared){if(['cancelled','not_submitted'].includes(ready.status)){setQuote(null);setRefresh(n=>n+1);return}persist();p.onTracked(saved.quote.id,p.asset);return}
    const q=ready.executionQuote
    if(!q||q.id!==saved.quote.id||q.asset!==p.asset||q.walletAddress.toLowerCase()!==p.walletAddress?.toLowerCase()||!sameBridgeDestination(destination,q.destinationAddress,saved.quote.destinationAddress)||q.destination!==destination||q.amountUnits!==String(parseUnits(saved.quote.amount,18))||q.totalInputUnits!==String(parseUnits(saved.quote.total,18))||q.receiveUnits!==String(parseUnits(saved.quote.receive,6)))throw Error('Bridge details changed. Review the bridge again.')
    const request=bscOutboundRequest(q,String(import.meta.env.VITE_PRIVY_APP_ID||''));if(JSON.stringify(request)!==JSON.stringify(ready.request))throw Error('Bridge details changed. Review the bridge again.')
    const {signature}=await generateAuthorizationSignature(structuredClone(request));if(!valid(key))throw Error('Your Pocket account changed.')
    persist();dispatched=true
    const r=await bscBridgeRequest(p.getAccessToken,'bsc',{action:'submit',quoteToken:saved.quoteToken,authorization:signature})
    trackPocketOperation(owner,'bridge',{...saved,approvalCompleted:true,...(r.txHash?{txHash:r.txHash}:{}),...(r.destinationTxHash?{destinationTxHash:r.destinationTxHash}:{})},['completed','failed','refunded','not_submitted'].includes(r.status)?r.status:'processing')
   }
   if(valid(key)){p.onTracked(saved.quote.id,p.asset);setAmount('');setQuote(null)}
  }catch(e){
   if(p.source==='bsc'&&prepared&&(!dispatched||(e as any).code==='bridge_not_submitted')){try{const r=await bscBridgeRequest(p.getAccessToken,'bsc',{action:'cancel',quoteToken:saved.quoteToken});if(['cancelled','not_submitted'].includes(r.status)){if(persisted)trackPocketOperation(owner,'bridge',saved,'cancelled');persisted=false;active.current=''}else{if(!persisted)persist()}}catch{if(!persisted)persist()}}
   if(p.source==='base'&&isPocketApprovalCancelled(e)){try{const r=await bscBridgeRequest(p.getAccessToken,'base',{action:'cancel',quoteToken:saved.quoteToken,circleUserToken:session.current?.userToken});if(!r.txHash&&['awaiting_approval','cancelled','not_submitted'].includes(r.status)){trackPocketOperation(owner,'bridge',saved,'cancelled');persisted=false;active.current=''}}catch{}}
   if(valid(key)){if(!persisted&&isPocketApprovalCancelled(e)){setCancelled(true);setAmount('');setQuote(null);setError('')}else setError((e as Error).message)}
  }finally{endPocketOperation(owner,saved.quote.id);lock.current=false;if(valid(key))setBusy(false)}
 }
 const shortfall=balance!==undefined&&Number(amount)>balance||quote?.sufficientBalance===false
 const sources=[...POCKET_BRIDGE_NETWORKS.filter(n=>p.asset==='USDC'||n!=='arc').map(value=>({value,label:pocketBridgeNetworkLabel(value)})),{value:'bsc',label:'BNB Chain'}]
 return <PocketBridgeForm cashFunding={p.cashFunding} onCancel={async()=>{if(await cancelPocketBridge(p.owner,pending,p.getAccessToken)){change('');setPending(null);setCancelled(true)}}} compact={p.cashFunding} reviewSheet processing={!!pending} reviewBusy={busy||preparing} cancelled={cancelled} asset={pending?.quote.asset||p.asset} source={p.source} destination={destination} sources={p.sourceOptions||sources} destinations={p.cashFunding?[{value:'base',label:'Cash balance'}]:p.source==='bsc'?[...POCKET_BRIDGE_NETWORKS.filter(n=>p.asset==='USDC'||n!=='arc').map(value=>({value,label:pocketBridgeNetworkLabel(value)})),{value:'xlayer',label:'X Layer'}]:[...POCKET_BRIDGE_NETWORKS.filter(n=>n!=='base'&&(p.asset==='USDC'||n!=='arc')).map(value=>({value,label:pocketBridgeNetworkLabel(value)})),{value:'bsc',label:'BNB Chain'}]} onReverse={p.cashFunding||destination==='xlayer'?undefined:p.onReverse||(()=>p.onRoute(destination as 'base'|'bsc'))} onSource={n=>p.cashFunding?p.onOther(n,false):n==='base'||n==='bsc'?p.onRoute(n):p.onOther(n,false)} onDestination={n=>{if(n===destination)return;version.current++;setQuote(null);setAmount('');setError('');if(p.onDestination)p.onDestination(n as BscBridgeDestination);else p.onOther(n,true)}} disabled={busy||preparing||!!pending} balance={balance} amount={pending?.quote.amount||amount} onAmount={change} onMax={()=>{if(balance===undefined)return;maxRequested.current=true;maxRoute.current=scope.current;retainedMax.current='';version.current++;setQuote(null);setError('');setAmount(bridgeBalanceText(balance));setRefresh(n=>n+1)}} maxDisabled={balance===undefined} quote={pending?.quote||quote?.quote} maxLoading={quoting&&maxRequested.current} quoteLoading={quoting} feedback={p.fundingError||error} amountHint={shortfall?'Insufficient funds':undefined} onRefresh={()=>setRefresh(n=>n+1)}>
 {pending&&active.current!==pending.quote.id?<button className="pocket-cta-primary w-full" onClick={()=>p.onTracked(pending.quote.id,pending.quote.asset)}>{p.cashFunding?'View top-up':'Continue bridge'}</button>:<PocketSlideAction approvalRequired={p.source==='bsc'} onPrepare={prepare} onApprovalBusyChange={setPreparing} status={busy?'pending':pending?'submitted':'idle'} loadingContent={quoting} disabled={busy||preparing||quoting||!!pending||!quote||!quote.sufficientBalance} onConfirm={()=>void execute()} labels={{idle:(p.cashFunding?'Confirm top-up':'Confirm bridge'),disabled:'Continue',pending:p.cashFunding?confirmingCashTopUp:'Preparing bridge',submitted:p.cashFunding?confirmingCashTopUp:'Bridging '+p.asset,successful:p.cashFunding?'Added to cash balance':'Bridge successful'}}/>}
 </PocketBridgeForm>
}
