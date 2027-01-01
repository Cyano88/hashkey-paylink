import {useEffect,useRef,useState} from 'react'
import usePocketIdentity from './usePocketIdentity'
import usePocketWallets from './usePocketWallets'
import {pocketApiUrl} from '../lib/pocketRoutes'

export type PredictionRow={ticker?:string;size?:string;id:string;title:string;side:string;outcome?:string;paymentAsset?:'USDC'|'CASH';kind?:'deposit'|'buy'|'sell'|'redeem'|'burn'|'withdraw';status?:string;usd:number|null;costUsd?:number|null;pnlUsd?:number|null;sellable?:boolean;result?:'won'|'lost';time?:number;amount?:string;receivedAmount?:string;destinationAsset?:string;destination?:string;chain?:string;txHash?:string;feeAmount?:string;feeAsset?:string;failureReason?:string}
type Values={items?:PredictionRow[];address:string;positions?:number|null;openPnl?:number|null;cash?:number|null;cashLoading?:boolean;cashFailed?:boolean;positionsLoading?:boolean;positionsFailed?:boolean}
type CashRead={balance?:number;lastAttempt:number;lastSuccess:number;failed:boolean}
const cashReads=new Map<string,CashRead>()
function cashReadFor(address:string){
  let value=cashReads.get(address)
  if(!value){if(cashReads.size>=128){const oldest=cashReads.keys().next().value;if(oldest)cashReads.delete(oldest)}value={lastAttempt:0,lastSuccess:0,failed:false};cashReads.set(address,value)}
  return value
}
export default function usePocketPredictionValue({enabled=true,includeCash=true,refreshMs=30000}:{enabled?:boolean;includeCash?:boolean;refreshMs?:number}={}){
  const identity=usePocketIdentity()
  const wallets=usePocketWallets(identity)
  const address=wallets.wallets.solana?.address
  const row=wallets.displayRows.find(item=>item.key==='solana')
  const reader=useRef(identity.getAccessToken)
  const refreshPositions=useRef<()=>void>(()=>{})
  const refreshCash=useRef<()=>void>(()=>{})
  useEffect(()=>{reader.current=identity.getAccessToken},[identity.getAccessToken])
  const [values,setValues]=useState<Values>()
  useEffect(()=>{
    if(!enabled||!address)return
    const owner=address
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>,busy=false,cashBusy=false
    let fastUntil=0, queued=false, activePosition=false
    const cashRead=cashReadFor(owner)
    async function refresh(checkCash=false,forceCash=false){
      clearTimeout(timer)
      if(busy||document.hidden||controller.signal.aborted)return
      busy=true
      const readCash=includeCash&&checkCash&&(forceCash||Date.now()-cashRead.lastAttempt>=60000)&&!cashBusy
      if(readCash)cashRead.lastAttempt=Date.now()
      setValues(prev=>({address:owner,items:prev?.address===owner?prev.items:undefined,positions:prev?.address===owner?prev.positions:undefined,openPnl:prev?.address===owner?prev.openPnl:undefined,cash:prev?.address===owner?prev.cash:cashRead.balance??null,cashLoading:readCash?true:prev?.address===owner?prev.cashLoading:false,cashFailed:prev?.address===owner?prev.cashFailed:cashRead.failed&&cashRead.balance===undefined,positionsLoading:true,positionsFailed:prev?.address===owner&&!!prev.positionsFailed}))
      async function positions(){
        const timeout=new AbortController()
        const stop=()=>timeout.abort()
        controller.signal.addEventListener('abort',stop,{once:true})
        const deadline=setTimeout(stop,9000)
        try{
        const token=await Promise.race([reader.current(),new Promise<null>(resolve=>timeout.signal.addEventListener('abort',()=>resolve(null),{once:true}))])
        if(!token)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view=positions&wallet='+encodeURIComponent(owner)),{signal:timeout.signal,cache:'no-store',headers:{authorization:'Bearer '+token}})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!Array.isArray(data.items))throw Error()
        const items:PredictionRow[]=data.items.map((row:PredictionRow)=>{
          const valid=typeof row.usd==='number'&&Number.isFinite(row.usd)&&row.usd>=0
          const cost=row.costUsd
          const pnlUsd=typeof row.pnlUsd==='number'&&Number.isFinite(row.pnlUsd)?row.pnlUsd:
            valid&&typeof cost==='number'&&Number.isFinite(cost)&&cost>=0?Math.round((row.usd!-cost)*1e6)/1e6:null
          return {...row,pnlUsd}
        })
        const openPnl=Number.isFinite(data.pnlUsd)?data.pnlUsd:items.length&&items.every(row=>typeof row.pnlUsd==='number')?items.reduce((sum,row)=>sum+row.pnlUsd!,0):null
        return {items,usd:typeof data.valueUsd==='number'&&Number.isFinite(data.valueUsd)&&data.valueUsd>=0?data.valueUsd:null,openPnl}
        }finally{clearTimeout(deadline);controller.signal.removeEventListener('abort',stop)}
      }
      async function cash(){
        const r=await fetch(pocketApiUrl('/api/solana-balance'),{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({asset:'CASH',accountAddress:owner})})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!data.ok||typeof data.balance!=='string'||!/^\d+$/.test(data.balance))throw Error()
        return Number(data.balance)/1e6
      }
      if(readCash){
        cashBusy=true
        void cash().then(result=>{
          if(controller.signal.aborted)return
          cashRead.balance=result;cashRead.lastSuccess=Date.now();cashRead.failed=false
          setValues(prev=>({address:owner,items:prev?.address===owner?prev.items:undefined,positions:prev?.address===owner?prev.positions:undefined,openPnl:prev?.address===owner?prev.openPnl:undefined,cash:result,cashLoading:false,cashFailed:false,positionsLoading:prev?.address===owner?prev.positionsLoading:false,positionsFailed:prev?.address===owner?prev.positionsFailed:false}))
        }).catch(()=>{
          if(controller.signal.aborted)return
          cashRead.failed=true
          setValues(prev=>({address:owner,items:prev?.address===owner?prev.items:undefined,positions:prev?.address===owner?prev.positions:undefined,openPnl:prev?.address===owner?prev.openPnl:undefined,cash:prev?.address===owner?prev.cash:cashRead.balance??null,cashLoading:false,cashFailed:true,positionsLoading:prev?.address===owner?prev.positionsLoading:false,positionsFailed:prev?.address===owner?prev.positionsFailed:false}))
        }).finally(()=>{cashBusy=false})
      }
      const positionValue=await positions().catch(()=>null)
      if(controller.signal.aborted)return
      setValues(prev=>{const last=prev?.address===owner?prev:undefined;return {address:owner,items:positionValue?positionValue.items:last?.items,positions:positionValue?positionValue.usd:last?.positions,openPnl:positionValue?positionValue.openPnl:last?.openPnl,cash:prev?.address===owner?prev.cash:cashRead.balance??null,cashLoading:prev?.address===owner?prev.cashLoading:undefined,cashFailed:prev?.address===owner?prev.cashFailed:false,positionsLoading:false,positionsFailed:positionValue===null}})
      busy=false
      if(positionValue)activePosition=positionValue.items.some(item=>Number(item.size)>0)
      const nextRefresh=activePosition||Date.now()<fastUntil?Math.min(refreshMs,5000):!positionValue?Math.min(refreshMs,10000):refreshMs
      if(queued){queued=false;timer=setTimeout(()=>refresh(true,true),750);return}
      if(!document.hidden)timer=setTimeout(()=>refresh(true),nextRefresh)
    }
    refreshPositions.current=()=>{void refresh(false)}
    refreshCash.current=()=>{cashRead.lastAttempt=0;if(busy||cashBusy){clearTimeout(timer);timer=setTimeout(()=>void refresh(true,true),750)}else void refresh(true,true)}
    const visibility=()=>{if(document.hidden)clearTimeout(timer);else void refresh(true)}
    const settled=()=>{fastUntil=Date.now()+30000;cashRead.lastAttempt=0;if(busy){queued=true;return}void refresh(true,true)}
    void refresh(true)
    document.addEventListener('visibilitychange',visibility)
    window.addEventListener('pocket:prediction-refresh',settled)
    return ()=>{controller.abort();clearTimeout(timer);refreshPositions.current=()=>{};refreshCash.current=()=>{};document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pocket:prediction-refresh',settled)}
  },[address,enabled,includeCash,refreshMs])
  const current=values?.address===address?values:undefined
  const usdc=row?.known?row.balance:undefined
  const total=typeof current?.cash==='number'&&typeof current.positions==='number'?current.cash+current.positions:null
  return {address,usdc,items:current?.items,resolved:wallets.resolved,cash:current?.cash,cashLoading:current?.cashLoading??Boolean(address),cashFailed:current?.cashFailed??false,positions:current?.positions,openPnl:current?.openPnl,positionsLoading:current?.positionsLoading??Boolean(address),positionsFailed:current?.positionsFailed??false,refreshPositions:()=>refreshPositions.current(),refreshCash:()=>refreshCash.current(),total}
}
export type PredictionValue=ReturnType<typeof usePocketPredictionValue>
