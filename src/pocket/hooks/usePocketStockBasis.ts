import {useEffect,useRef,useState} from 'react'
import usePocketIdentity from './usePocketIdentity'
import {stockApiResponse,stockRead,invalidateStockReads} from '../api/pocketStockRead'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {STOCK_ATTEMPTS_UPDATED} from '../lib/pocketStockSubmission'
import type {StockBasis} from '../lib/pocketStockPnl'
import {cachedStockBasis,saveStockBasis} from '../lib/pocketStockBasisCache'
export function usePocketStockBasisState(wallet:string|undefined,enabled:boolean){
 const {authenticated,user,getAccessToken}=usePocketIdentity(),readToken=useRef(getAccessToken);readToken.current=getAccessToken
 const scope=enabled&&authenticated&&user?.id&&wallet?user.id+':'+wallet.toLowerCase():''
 const [state,setState]=useState<{scope:string;basis:StockBasis|null;loading:boolean}>({scope:'',basis:null,loading:false})
 useEffect(()=>{
  if(!scope)return
  let stopped=false,running=false,queued=false,force=false
  const update=async()=>{
   if(stopped||document.visibilityState==='hidden')return
   if(running){queued=true;return}
   running=true
   setState(previous=>({scope,basis:previous.scope===scope?previous.basis:cachedStockBasis(scope),loading:true}))
   try{const token=await readToken.current();if(!token)throw Error('Session unavailable')
    if(force){invalidateStockReads(token,'stock-cost-basis');force=false}
    const data=await stockRead<{basis:StockBasis|null}>(token,'stock-cost-basis',async()=>stockApiResponse(await fetch(pocketApiUrl('/api/pocket/xstocks/notifications?basis=1'),{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(12000),cache:'no-store'})))
    const basis=data.basis
    if(basis&&basis.wallet.toLowerCase()!==wallet!.toLowerCase())throw Error('Wallet changed')
    saveStockBasis(scope,basis)
    if(!stopped)setState({scope,basis,loading:false})
   }catch{
    // A failed refresh does not erase verified basis for this wallet. Consumers
    // still require the exact current holding quantity before showing P/L.
    if(!stopped)setState(previous=>({scope,basis:previous.scope===scope?previous.basis:cachedStockBasis(scope),loading:false}))
   }finally{running=false;if(queued&&!stopped){queued=false;void update()}}
  }
  const changed=()=>{force=true;void update()}
  void update();const timer=setInterval(()=>void update(),30000)
  window.addEventListener(STOCK_ATTEMPTS_UPDATED,changed);document.addEventListener('visibilitychange',update)
  return()=>{stopped=true;clearInterval(timer);window.removeEventListener(STOCK_ATTEMPTS_UPDATED,changed);document.removeEventListener('visibilitychange',update)}
 },[scope,wallet])
 return {basis:scope?(state.scope===scope?state.basis:cachedStockBasis(scope)):null,loading:!!scope&&(state.scope!==scope||state.loading)}
}

export default function usePocketStockBasis(wallet:string|undefined,enabled:boolean){return usePocketStockBasisState(wallet,enabled).basis}
