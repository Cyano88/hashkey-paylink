import {useCallback,useEffect,useState,type ReactNode} from 'react'
import {useNavigate,useSearchParams} from 'react-router-dom'
import usePocketIdentity from '../hooks/usePocketIdentity'
import PocketNativeSendPage from './PocketNativeSendPage'
import PocketTransactionSheet from '../components/PocketTransactionSheet'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketLoadingState from '../components/PocketLoadingState'
import {readPocketRequests,preparePocketRequestPayment,completePocketRequest,type PocketRequestItem} from '../api/pocketRequestsClient'
import {requestAsset} from '../lib/pocketRequestAssets'
export type AssetRequestPayment={request:PocketRequestItem;onSubmitted(hash:string):void}
export default function PocketAssetRequestPayment({circle,xlayer}:{circle:ReactNode;xlayer(payment:AssetRequestPayment):ReactNode}){
 const identity=usePocketIdentity(),[params]=useSearchParams(),navigate=useNavigate(),id=params.get('request')||''
 const key='pocket.request.asset-payment:'+identity.user?.id+':'+id
 const [request,setRequest]=useState<PocketRequestItem|null>(null),[error,setError]=useState(''),[hash,setHash]=useState(()=>localStorage.getItem(key)||''),[retry,setRetry]=useState(0)
 useEffect(()=>{setHash(localStorage.getItem(key)||'');setRequest(null)},[key])
 const onSubmitted=useCallback((value:string)=>{localStorage.setItem(key,value);setHash(value)},[key])
 useEffect(()=>{if(!identity.authenticated)return;let active=true;setError('');void(async()=>{try{const token=await identity.getAccessToken();if(!token)throw Error('Sign in to continue.');const item=(await readPocketRequests(token)).find(r=>r.id===id&&r.direction==='incoming');if(!item)throw Error('Request unavailable.');if(!['accepted','paid'].includes(item.status))throw Error('Open this request from Notifications to accept it first.');if(!requestAsset(item.network,item.asset||'USDC'))throw Error('This asset is unavailable for request payments.');const prepared=item.status==='paid'?item:await preparePocketRequestPayment(token,id);if(active){setRequest(prepared);if(prepared.submittedHash)setHash(prepared.submittedHash)}}catch(e){if(active)setError((e as Error).message)}})();return()=>{active=false}},[id,identity.authenticated,identity.getAccessToken,retry])
 useEffect(()=>{if(!hash||!request||request.status==='paid')return;let active=true,running=false;const confirm=async()=>{if(running||document.visibilityState==='hidden')return;running=true;try{const token=await identity.getAccessToken();if(!token)throw Error('Sign in to confirm this payment.');const next=await completePocketRequest(token,id,hash);if(active){setRequest(next);setError('');localStorage.removeItem(key)}}catch(e){if(active)setError((e as Error).message)}finally{running=false}};void confirm();const timer=setInterval(confirm,4000);return()=>{active=false;clearInterval(timer)}},[hash,request?.status,id,key,identity.getAccessToken])
 if(!request)return error?<PocketRouteShell active="home" refreshEnabled={false} onSelect={()=>navigate('/home')}><PocketFlowHeader title="Pay request" onBack={()=>navigate('/notifications')}/><p role="alert" className="text-center text-sm text-gray-500">{error}</p><button className="pocket-cta-primary mt-5 w-full" onClick={()=>setRetry(v=>v+1)}>Continue</button></PocketRouteShell>:<PocketLoadingState active="home"/>
 if(hash||request.status==='paid')return <PocketTransactionSheet title="Request payment" state={request.status==='paid'?'successful':'pending'} statusLabel={request.status==='paid'?'Request paid':'Confirming payment'} amount={request.amount+' '+(request.asset||'USDC')} detail={error||undefined} onDone={()=>navigate('/notifications')}/>
 if(request.network==='xlayer')return <>{xlayer({request,onSubmitted})}</>
 if(['ETH','POL','SOL','EURC'].includes(request.asset||''))return <PocketNativeSendPage payment={{request,onSubmitted}}/>
 return <>{circle}</>
}
