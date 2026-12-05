import {useEffect,useRef,useState} from 'react'
import usePocketIdentity from './usePocketIdentity'
import usePocketWallets from './usePocketWallets'
import {pocketApiUrl} from '../lib/pocketRoutes'

export type PredictionRow={ticker?:string;size?:string;id:string;title:string;side:string;usd:number|null;time?:number}
type Values={items?:PredictionRow[];address:string;positions?:number|null;cash?:number|null}
export default function usePocketPredictionValue(){
  const identity=usePocketIdentity()
  const wallets=usePocketWallets(identity)
  const address=wallets.wallets.solana?.address
  const row=wallets.displayRows.find(item=>item.key==='solana')
  const reader=useRef(identity.getAccessToken)
  useEffect(()=>{reader.current=identity.getAccessToken},[identity.getAccessToken])
  const [values,setValues]=useState<Values>()
  useEffect(()=>{
    if(!address)return
    const owner=address
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>,busy=false,lastCash=0
    async function refresh(checkCash=false){
      clearTimeout(timer)
      if(busy||document.hidden||controller.signal.aborted)return
      busy=true
      async function positions(){
        const token=await reader.current()
        if(!token)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view=positions&wallet='+encodeURIComponent(owner)),{signal:controller.signal,cache:'no-store',headers:{authorization:'Bearer '+token}})
        if(!r.ok)throw Error()
        const data=await r.json()
        return {items:Array.isArray(data.items)?data.items:undefined,usd:typeof data.valueUsd==='number'&&Number.isFinite(data.valueUsd)&&data.valueUsd>=0?data.valueUsd:null}
      }
      async function cash(){
        const r=await fetch(pocketApiUrl('/api/solana-balance'),{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({asset:'CASH',accountAddress:owner})})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!data.ok||typeof data.balance!=='string'||!/^\d+$/.test(data.balance))throw Error()
        return Number(data.balance)/1e6
      }
      const readCash=checkCash&&Date.now()-lastCash>120000
      if(readCash)lastCash=Date.now()
      const [positionValue,cashValue]=await Promise.all([positions().catch(()=>null),readCash?cash().catch(()=>null):undefined])
      if(controller.signal.aborted)return
      setValues(prev=>({address:owner,items:positionValue?.items,positions:positionValue?.usd??null,cash:cashValue??(prev?.address===owner?prev.cash:undefined)}))
      busy=false
      if(!document.hidden)timer=setTimeout(refresh,30000)
    }
    const visibility=()=>{if(document.hidden)clearTimeout(timer);else void refresh(true)}
    void refresh(true)
    document.addEventListener('visibilitychange',visibility)
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility)}
  },[address])
  const current=values?.address===address?values:undefined
  const usdc=row?.known?row.balance:undefined
  const total=typeof usdc==='number'&&typeof current?.cash==='number'&&typeof current.positions==='number'?usdc+current.cash+current.positions:null
  return {address,usdc,items:current?.items,resolved:wallets.resolved,cash:current?.cash,positions:current?.positions,total}
}
export type PredictionValue=ReturnType<typeof usePocketPredictionValue>
