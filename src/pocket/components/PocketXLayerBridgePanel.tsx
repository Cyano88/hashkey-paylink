import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import {cancelPocketBridge} from '../lib/pocketCancelBridge'
import { POCKET_BRIDGE_QUOTE_DEBOUNCE_MS } from '../lib/pocketBridgeQuoteTiming'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {pocketPricingMessage} from '../lib/pocketPricingMessage'
import usePocketQuoteExpired from '../hooks/usePocketQuoteExpired'
import {POCKET_XLAYER_MINIMUM_AMOUNT} from '../lib/pocketXLayerMinimum'
import {isPocketQuoteRejection} from '../lib/pocketQuoteRejection'
import {useEffect,useRef,useState} from 'react'
import {executeCircleEvmEmailChallenge,type CircleEvmEmailSession} from '../../lib/circleEvmEmailWallet'
import PocketBridgeForm from './PocketBridgeForm'
import PocketSlideAction from './PocketSlideAction'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {POCKET_BRIDGE_NETWORKS,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
import {beginPocketOperation,endPocketOperation,trackPocketOperation,readPocketOperations,POCKET_OPERATIONS_UPDATED} from '../lib/pocketOperationRecovery'
import type {PocketBridgeNetwork} from '../api/pocketBridgeClient'

type Quote={id:string;rail:'xlayer';asset:'USDC'|'USDT';refundOptions?:Array<{network:string;asset:'USDC'|'USDT';recipient:string}>;source:'base';destination:'xlayer';walletAddress:string;amount:string;total:string;receive:string;minimumReceive:string;fee:string;networkFeeUnits:string;expiresAt:number}
type Pending={quote:Quote;quoteToken:string;challengeId?:string;txHash?:string}
export async function xlayerBridgeRequest(getAccessToken:()=>Promise<string|null>,body?:Record<string,unknown>){
 const token=await getAccessToken();if(!token)throw Error('Sign in to bridge stablecoins.')
 const res=await fetch(pocketApiUrl('/api/pocket/xlayer-bridge'),{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000),cache:'no-store'})
 const data=await res.json();if(!res.ok||!data.ok)throw Object.assign(Error(data.error||'Bridge is unavailable. Try again.'),{status:res.status,code:data.code,maximumAmountUnits:data.maximumAmountUnits,submissionRejected:body?.action==='execute'&&[400,409,422].includes(res.status)});return data
}
type Props={outboundEnabled?:boolean;onOutbound?():void;asset?:'USDC'|'USDT';owner:string;balance?:number;getAccessToken():Promise<string|null>;ensureWallet(network:'base'):Promise<{address:string}|null>;getSession(network:'base',address:string):Promise<CircleEvmEmailSession>;onBusyChange(busy:boolean):void;onTracked(id:string,asset?:'USDC'|'USDT'):void;onDestination(network:PocketBridgeNetwork):void;onSource(network:PocketBridgeNetwork):void;refresh():Promise<unknown>}
export default function PocketXLayerBridgePanel(p:Props){
 const [cancelled,setCancelled]=useState(false)
 const asset=p.asset||'USDC'
 const [amount,setAmount]=useState(''),[quoted,setQuoted]=useState<(Pending&{sufficientBalance:boolean})|null>(null),[quoting,setQuoting]=useState(false),[busy,setBusy]=useState(false),[preparing,setPreparing]=useState(false),[error,setError]=useState(''),[refresh,setRefresh]=useState(0)
 const [pending,setPending]=useState<Pending|null>(null),[pendingState,setPendingState]=useState('')
 const maxRoute=useRef('');const maxRequested=useRef(false),retainedMax=useRef('')
 const activeAttempt=useRef<string|null>(null)
 const session=useRef<CircleEvmEmailSession|null>(null),version=useRef(0),mounted=useRef(true),lock=useRef(false),owner=useRef(p.owner)
 owner.current=p.owner
 if(maxRequested.current&&maxRoute.current!==(p.owner+'|'+asset))maxRequested.current=false
 const current=(account:string)=>mounted.current&&owner.current===account
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;version.current++}},[])
 useEffect(()=>{p.onBusyChange(busy||preparing);return()=>p.onBusyChange(false)},[busy,preparing,p.onBusyChange])
 useEffect(()=>{
  activeAttempt.current=null
  const load=()=>{
   const records=readPocketOperations(p.owner)
   const finished=records.find(r=>r.pending.quote.id===activeAttempt.current&&['completed','failed','refunded','cancelled','not_submitted'].includes(r.state))
   if(finished){activeAttempt.current=null;if(!['cancelled','not_submitted'].includes(finished.state))p.onTracked(finished.pending.quote.id,finished.pending.quote.asset)}
   const saved=records.find(r=>r.pending.quote.rail==='xlayer'&&r.pending.quote.source==='base'&&!['completed','failed','refunded','cancelled','not_submitted'].includes(r.state)&&(r.pending.quote.id===activeAttempt.current||!r.pending.txHash&&!r.pending.approvalCompleted&&!r.pending.sourceConfirmed))
   setPending(saved?.pending||null);setPendingState(saved?.state||'')
  }
  load();window.addEventListener(POCKET_OPERATIONS_UPDATED,load);return()=>window.removeEventListener(POCKET_OPERATIONS_UPDATED,load)
 },[p.owner])
 useEffect(()=>{
  if(busy||preparing)return
  if(retainedMax.current===p.owner+'|'+asset+'|'+amount){retainedMax.current='';return}
  const n=++version.current,account=p.owner
  setQuoted(null);session.current=null;setError('');setQuoting(false)
  if(pending||busy||!/^\d+(\.\d{1,6})?$/.test(amount)||Number(amount)<POCKET_XLAYER_MINIMUM_AMOUNT)return
  setQuoting(true)
  const timer=window.setTimeout(()=>void(async()=>{
   try{
    const wallet=await p.ensureWallet('base');if(!wallet)throw Error('Open your Base wallet to continue.')
    if(n!==version.current||!current(account))return
    const active=await p.getSession('base',wallet.address)
    if(n!==version.current||!current(account))return
    const request=(value:string)=>xlayerBridgeRequest(p.getAccessToken,{action:'quote',source:'base',destination:'xlayer',asset,amount:value,circleUserToken:active.userToken})
    const isMax=maxRequested.current,result=isMax?await pocketBridgeMax(p.balance!,6,request,()=>n===version.current&&current(account)):await request(amount)
    if(n!==version.current||!current(account))return
    session.current=active;if(isMax&&result.quote.amount!==amount){retainedMax.current=p.owner+'|'+asset+'|'+result.quote.amount;setAmount(result.quote.amount)}setQuoted(result)
   }catch(e){if(n===version.current&&current(account))setError((e as Error).message)}finally{if(n===version.current&&current(account))setQuoting(false)}
  })(),POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
  return()=>{clearTimeout(timer);version.current++}
 },[amount,asset,p.owner,refresh,pending?.quote.id])

 async function prepare(){
  if(quoted&&quoted.quote.expiresAt<=Date.now()){
   const account=p.owner,n=++version.current;setQuoting(true);setError('')
   try{const active=await p.getSession('base',quoted.quote.walletAddress);const next=await xlayerBridgeRequest(p.getAccessToken,{action:'quote',source:'base',destination:'xlayer',asset,amount,circleUserToken:active.userToken});if(n===version.current&&current(account)){session.current=active;setQuoted(next)}}
   catch(e){if(n===version.current&&current(account)){setQuoted(null);setError((e as Error).message)}}
   finally{if(n===version.current&&current(account))setQuoting(false)}
   throw Error('Review refreshed quote')
  }
  try{
   if(!quoted||quoted.quote.expiresAt<=Date.now())throw Error('Refresh the bridge amount before continuing.')
   const account=p.owner,active=await p.getSession('base',quoted.quote.walletAddress)
   if(!current(account)||!quoted||quoted.quote.expiresAt<=Date.now())throw Error('Refresh the bridge amount before continuing.')
   session.current=active
  }catch(e){setError((e as Error).message);throw e}
 }
 const changeAmount=(value:string)=>{maxRequested.current=false;retainedMax.current='';if(value===amount)return;version.current++;setQuoted(null);setError('');setAmount(value)}
 async function execute(savedValue?:Pending){
  if(lock.current||(!savedValue&&(!quoted||!quoted.sufficientBalance||!session.current)))return
  const value=savedValue||quoted!,account=p.owner
  if(!savedValue&&value.quote.expiresAt<=Date.now()){setRefresh(n=>n+1);return}
  setCancelled(false);activeAttempt.current=value.quote.id
  lock.current=true;setBusy(true);setError('');beginPocketOperation(account,value.quote.id)
  let saved:Pending={...value}
  try{
   // Persist before the network call. A lost response must not invite a second debit.
   trackPocketOperation(account,'bridge',saved)
   const active=savedValue?await p.getSession('base',saved.quote.walletAddress):session.current!
   if(!current(account))return
   const result=await xlayerBridgeRequest(p.getAccessToken,{action:savedValue?'resume':'execute',quoteToken:saved.quoteToken,circleUserToken:active.userToken})
   if(!current(account))return
   if(!result.challengeId)return
   saved={...saved,challengeId:result.challengeId};trackPocketOperation(account,'bridge',saved)
   const approval=await executeCircleEvmEmailChallenge({session:active,challengeId:result.challengeId,approval:{asset:saved.quote.asset,amount:saved.quote.amount,totalAmount:saved.quote.total,purpose:'bridge'},pendingMessage:'Your bridge is saved. We will update it automatically.'})
   if(!current(account))return
   saved={...saved,approvalCompleted:true,...(approval.transactionHash?{txHash:approval.transactionHash}:{})} as Pending;trackPocketOperation(account,'bridge',saved)
   p.onTracked(saved.quote.id,saved.quote.asset);setAmount('');setQuoted(null);void p.refresh()
  }catch(e){if(current(account)){
   if(isPocketApprovalCancelled(e)&&!saved.txHash){
    try{const state=await xlayerBridgeRequest(p.getAccessToken,{action:'cancel',quoteToken:saved.quoteToken,circleUserToken:session.current?.userToken});if(current(account)&&!state.txHash&&['awaiting_approval','not_submitted','cancelled'].includes(state.status)){activeAttempt.current=null;trackPocketOperation(account,'bridge',saved,'cancelled');setPending(null);setQuoted(null);setAmount('');setCancelled(true);setError('');return}}catch{/* Preserve uncertain submission for recovery. */}
   }

   if(!savedValue&&!saved.challengeId&&isPocketQuoteRejection(e)){
    activeAttempt.current=null;trackPocketOperation(account,'bridge',saved,'not_submitted');setPending(null);setQuoted(null);setRefresh(n=>n+1)
   }else setError((e as Error).message)
  }}finally{endPocketOperation(account,value.quote.id);lock.current=false;if(current(account))setBusy(false)}
 }
 const expired=usePocketQuoteExpired(quoted?.quote.expiresAt)
 const shortfall=p.balance!==undefined&&Number(amount)>p.balance||quoted?.sufficientBalance===false
 return <PocketBridgeForm onCancel={async()=>{if(await cancelPocketBridge(p.owner,pending,p.getAccessToken)){changeAmount('');setPending(null);setCancelled(true)}}} onReverse={p.outboundEnabled?p.onOutbound:undefined} processing={!!pending} cancelled={cancelled} reviewSheet reviewBusy={busy||preparing} feedback={error} onRefresh={()=>{setQuoted(null);setRefresh(n=>n+1)}} exactQuoteAmounts asset={pending?.quote.asset||asset} disabled={busy||preparing||!!pending} source="base" destination="xlayer" sources={[...POCKET_BRIDGE_NETWORKS.filter(n=>asset==='USDC'||!['arc','solana'].includes(n)).map(value=>({value,label:pocketBridgeNetworkLabel(value)})),...(p.outboundEnabled?[{value:'xlayer',label:'X Layer'}]:[])]} destinations={[...POCKET_BRIDGE_NETWORKS.filter(n=>n!=='base'&&(asset==='USDC'||!['arc','solana'].includes(n))).map(value=>({value,label:pocketBridgeNetworkLabel(value)})),{value:'xlayer',label:'X Layer'}]} onSource={n=>{if(n==='xlayer')p.onOutbound?.();else p.onSource(n as PocketBridgeNetwork)}} onDestination={n=>{if(n!=='xlayer')p.onDestination(n as PocketBridgeNetwork)}} balance={p.balance} amount={pending?.quote.amount||amount} onAmount={changeAmount} maxDisabled={p.balance===undefined} onMax={()=>{if(p.balance===undefined)return;maxRequested.current=true;maxRoute.current=p.owner+'|'+asset;retainedMax.current='';version.current++;setQuoted(null);setError('');setAmount(bridgeBalanceText(p.balance));setRefresh(n=>n+1)}} quote={pending?.quote||quoted?.quote} maxLoading={quoting&&maxRequested.current} quoteLoading={quoting} amountHint={shortfall?'Insufficient funds':!pending&&Number(amount)>0&&Number(amount)<POCKET_XLAYER_MINIMUM_AMOUNT?'Minimum '+POCKET_XLAYER_MINIMUM_AMOUNT+' '+asset:undefined}>
  {(pending?.quote||quoted?.quote)?.refundOptions?.some(r=>r.asset!==(pending?.quote||quoted?.quote)?.asset)&&<p className="text-xs text-gray-500 dark:text-gray-400">If this bridge cannot finish, your refund may arrive as USDC on X Layer.</p>}
  {pending&&activeAttempt.current===pending.quote.id&&!['awaiting_approval','needs_review'].includes(pendingState)?<PocketSlideAction approvalRequired={false} status={busy?'pending':'submitted'} disabled onConfirm={()=>{}} labels={{idle:'Confirm bridge',pending:'Preparing bridge',submitted:'Bridging '+pending.quote.asset,successful:'Bridge successful'}}/>:pending?<button className="pocket-cta-primary w-full" disabled={busy||preparing} onClick={()=>pendingState==='awaiting_approval'?void execute(pending):p.onTracked(pending.quote.id,pending.quote.asset)}>{busy?'Checking bridge':pendingState==='awaiting_approval'?'Continue approval':'Continue bridge'}</button>:error&&!quoted&&!quoting?<button className="pocket-cta-primary w-full" onClick={()=>setRefresh(n=>n+1)}>Continue</button>:<PocketSlideAction approvalRequired={false} onPrepare={prepare} onApprovalBusyChange={setPreparing} loadingContent={quoting} status={busy?'pending':'idle'} disabled={busy||preparing||quoting||!quoted||!quoted.sufficientBalance} onConfirm={()=>void execute()} labels={{idle:expired?'Continue':'Confirm bridge',disabled:shortfall?'Insufficient balance':quoting?'Updating amount':!amount?'Enter bridge amount':'Amount unavailable',pending:'Preparing bridge',submitted:'Bridging '+asset,successful:'Bridge successful'}}/>}
 </PocketBridgeForm>
}
