import {useCallback,useMemo,useRef} from 'react'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {useAuthorizationSignature,useWallets} from '@privy-io/react-auth'
import {parseUnits} from 'viem'
import PocketNativeSwapPanel,{type NativeSwapAdapter} from './PocketNativeSwapPanel'
import {POCKET_BSC} from '../lib/pocketBsc'
import {bscSwapRequest} from '../lib/pocketBscSwap'
import {pocketApiUrl} from '../lib/pocketRoutes'

type Props={initialOutputAsset?:string;initialInputAsset?:string;onInputAssetChange?(asset:string):void;owner:string;walletAddress?:string;getAccessToken():Promise<string|null>;onBusyChange(busy:boolean):void;refresh():Promise<unknown>}
/** Privy execution adapter only. All form, confirmation and result UI is shared. */
export default function PocketBscSwapPanel(p:Props){
 const {wallets}=useWallets(),{generateAuthorizationSignature}=useAuthorizationSignature()
 const balances=usePocketBscBalances()
 const current=useRef({p,wallets,sign:generateAuthorizationSignature});current.current={p,wallets,sign:generateAuthorizationSignature}
 const scope=p.owner+':'+(p.walletAddress||'').toLowerCase()
 const adapter=useMemo<NativeSwapAdapter>(()=>{
  const identity=async()=>{
   const live=current.current,matching=live.wallets.filter(w=>w.walletClientType==='privy'&&w.address.toLowerCase()===live.p.walletAddress?.toLowerCase())
   if(live.p.owner+':'+(live.p.walletAddress||'').toLowerCase()!==scope||matching.length!==1)throw Error('Reconnect your Pocket wallet.')
   return matching[0].address
  }
  async function request(body?:Record<string,unknown>,approval?:string):Promise<any>{
   const wallet=await identity(),token=await current.current.p.getAccessToken()
   if(!token)throw Error('Sign in to continue.')
   const response=await fetch(pocketApiUrl('/api/pocket/bsc-swap'),{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',...(approval?{'x-pocket-payment-approval':approval}:{})},body:JSON.stringify({...body,action:body?.action||'capabilities',wallet}),signal:AbortSignal.timeout(30000),cache:'no-store'})
   if(!body&&response.status===404)return {ok:true,enabled:false,pending:[]}
   const data=await response.json()
   await identity()
   if(!response.ok||!data.ok)throw Object.assign(Error(typeof data.error==='string'?data.error:'Could not update this swap.'),{status:response.status,code:data.code,retryAfter:response.status===429?Number(response.headers.get('Retry-After'))||60:0})
   // Prepared means no server-side send was claimed. Cancel that reservation
   // atomically before releasing an interrupted signing attempt for a new quote.
   if(body?.action==='status'&&data.status==='prepared')return request({action:'cancel',quoteToken:body.quoteToken})
   return {...data,status:data.status==='cancelled'?'not_submitted':data.status}
  }
  return {assets:Object.values(POCKET_BSC.assets),identity,request,execute:async(value,approval,onDispatch)=>{
   const wallet=await identity(),prepared=await request({action:'prepare',quoteToken:value.quoteToken},approval)
   if(prepared.status!=='prepared'){onDispatch();return prepared}
   let signature:string
   try{
    const q=prepared.executionQuote
    if(!q||q.id!==value.quote.id||q.walletAddress.toLowerCase()!==wallet.toLowerCase()||q.from!==value.quote.tokenIn.symbol||q.to!==value.quote.tokenOut.symbol||q.totalInputUnits!==String(parseUnits(value.quote.amount,18)))throw Error('Swap details changed. Review the swap again.')
    const canonical=bscSwapRequest(q,String(import.meta.env.VITE_PRIVY_APP_ID||''))
    if(JSON.stringify(canonical)!==JSON.stringify(prepared.request))throw Error('Swap details changed. Review the swap again.')
    signature=(await current.current.sign(structuredClone(canonical))).signature
    await identity()
   }catch(reason){
    let cancelled
    try{cancelled=await request({action:'cancel',quoteToken:value.quoteToken})}catch{onDispatch();throw Error('Still checking this swap.')}
    if(cancelled.status!=='not_submitted'){onDispatch();return cancelled}
    const message=reason instanceof Error?reason.message:''
    throw Error(message==='Swap details changed. Review the swap again.'?message:isPocketApprovalCancelled(reason)?'Approval cancelled.':'Approval could not be completed. Try again.')
   }
   onDispatch()
   try{return await request({action:'submit',quoteToken:value.quoteToken,authorization:signature})}
   catch(reason){
    if((reason as {code?:string}).code==='swap_not_submitted'){
     // Release only a server-verified, unclaimed operation. If cancellation
     // races a send, its returned state wins and recovery continues normally.
     const released=await request({action:'cancel',quoteToken:value.quoteToken})
     if(released.status!=='not_submitted')return released
     throw Object.assign(reason as Error,{confirmedNotSubmitted:true})
    }
    throw reason
   }
  }}
 },[scope])
 const refresh=useCallback(async()=>{await Promise.all([balances.refresh(),current.current.p.refresh()])},[balances.refresh])
 const values=Object.fromEntries(balances.holdings.map(row=>[row.symbol,balances.address?.toLowerCase()===p.walletAddress?.toLowerCase()&&row.known&&!row.stale?row.quantity:null]))
 return <PocketNativeSwapPanel displayBalances={Object.fromEntries(balances.holdings.map(row=>[row.symbol,balances.address?.toLowerCase()===p.walletAddress?.toLowerCase()&&row.known?row.quantity:null]))} balanceLoading={balances.busy} balanceFailed={!!balances.unavailable} initialInputAsset={p.initialInputAsset} initialOutputAsset={p.initialOutputAsset} onInputAssetChange={p.onInputAssetChange} key={scope} owner={p.owner} network="bsc" adapter={adapter} balances={values} getAccessToken={p.getAccessToken} onBusyChange={p.onBusyChange} refresh={refresh}/>
}
