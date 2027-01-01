import {cachedPocketAssetRows,readPocketAssetRows} from '../lib/pocketAssetBalanceReads'
import {pocketBaseEurcEnabled} from '../lib/pocketEurcRelease'
import {useCallback,useEffect,useRef,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
import type {PocketEurcBalance} from '../lib/pocketEurc'
import {registerPocketRefreshHandler} from '../lib/pocketRefresh'
import type {CirclePocketWallets} from '../models/pocketWallet'

export default function usePocketEurcBalances(input:{owner:string;getAccessToken():Promise<string|null>;wallets:CirclePocketWallets;enabled?:boolean}) {
 const enabled=pocketBaseEurcEnabled&&(input.enabled??true)&&!!input.owner
 const scope=JSON.stringify([input.owner,...['base','arc'].map(n=>{const w=input.wallets[n as keyof CirclePocketWallets];return [n,w?.address,w?.walletId,w?.updatedAt]})])
 const cacheKey='Eurc:'+scope
 const latest=useRef(input);latest.current=input
 const current=useRef(scope);current.current=scope
 const [state,setState]=useState<{scope:string;rows:PocketEurcBalance[];busy:boolean;error:boolean}>({scope,rows:cachedPocketAssetRows<PocketEurcBalance>(cacheKey)||[],busy:enabled,error:false})
 const trigger=useRef<()=>Promise<void>>(async()=>{})
 const refresh=useCallback(()=>trigger.current(),[])
 useEffect(()=>{
  if(!enabled)return
  let disposed=false,running=false,retries=0
  let retryTimer:ReturnType<typeof setTimeout>|undefined
  const valid=()=>!disposed&&current.current===scope
  const recover=()=>{if(retries>=1||retryTimer||!valid())return;retries++;retryTimer=setTimeout(()=>{retryTimer=undefined;void load(true)},5000)}
  const load=async(force=false)=>{
   if(running||!valid()||document.visibilityState==='hidden')return
   running=true;setState(s=>({scope,rows:s.scope===scope?s.rows:[],busy:true,error:false}))
   try{
    const rows=await readPocketAssetRows<PocketEurcBalance>(cacheKey,async()=>{
    const token=await latest.current.getAccessToken();if(!token)throw Error('Sign in again')
    const response=await fetch(pocketApiUrl('/api/pocket/balances?assets=eurc'),{headers:{authorization:'Bearer '+token},cache:'no-store',signal:AbortSignal.timeout(15000)})
    const b=await response.json()
    if(!response.ok||!b.ok||!Array.isArray(b.rows)||b.rows.length!==2)throw Error('Native balances unavailable')
    const networks=['base','arc']
    for(let i=0;i<networks.length;i++){
     const r=b.rows[i],wallet=latest.current.wallets[networks[i] as keyof CirclePocketWallets]
     const equal=String(r.address??'').toLowerCase()===String(wallet?.address??'').toLowerCase()
     if(r.network!==networks[i]||r.symbol!=='EURC'||!equal||!['ok','error'].includes(r.status)||!(r.quantity===null||Number.isFinite(r.quantity)&&r.quantity>=0)||!(r.valueUsd===null||Number.isFinite(r.valueUsd)&&r.valueUsd>=0)||!Number.isFinite(r.observedAt))throw Error('Wallet balances changed')
    }
    if(current.current!==scope)throw Error('Wallet changed')
    return b.rows
    },force)
    if(rows.some(r=>r.status==='error'||r.quantity===null))recover();else retries=0
    if(valid())setState(previous=>({scope,rows:rows.map((r:PocketEurcBalance)=>{const old=previous.scope===scope?previous.rows.find(o=>o.network===r.network&&o.address===r.address):undefined;return r.quantity===null&&old?{...old,status:'error'}:r}),busy:false,error:rows.some((r:PocketEurcBalance)=>r.status==='error'||r.valueUsd===null)}))
   }catch{recover();if(valid())setState(s=>({scope,rows:s.scope===scope?s.rows.map(row=>({...row,status:'error' as const})):[],busy:false,error:true}))}finally{running=false}
  }
  trigger.current=()=>load(true);void load()
  const resume=()=>{void load()},timer=window.setInterval(resume,45000),unregister=registerPocketRefreshHandler(()=>load(true))
  window.addEventListener('online',resume);document.addEventListener('visibilitychange',resume)
  return()=>{disposed=true;clearTimeout(retryTimer);clearInterval(timer);unregister();window.removeEventListener('online',resume);document.removeEventListener('visibilitychange',resume);trigger.current=async()=>{}}
 },[scope,enabled])
 const active=state.scope===scope?state:{rows:[],busy:enabled,error:false}
 const rows=enabled?active.rows:[]
 return {rows,busy:active.busy,unavailable:enabled&&active.error,complete:!enabled||rows.length===2&&rows.every(r=>r.quantity!==null&&r.valueUsd!==null),total:rows.reduce((sum,r)=>sum+(r.valueUsd??0),0),refresh}
}
