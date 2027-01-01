import {isBaseShare} from '../lib/pocketBaseShares'
import {useEffect,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
export const STOCK_CHART_RANGES=['1D','5D','1M','6M','1Y','ALL'] as const
export type StockChartRange=typeof STOCK_CHART_RANGES[number]
export type StockChartPoint={time:number;usd:number}
export type StockHistory={address:string;range:StockChartRange;points:StockChartPoint[];fetchedAt:number;complete:boolean;source:'OKX'|'CoinGecko'}
const cache=new Map<string,StockHistory>(),pending=new Map<string,Promise<StockHistory>>()
const attempts=new Map<string,number>()
const storageKey='pocket:xstocks:history:v1'
function valid(h:StockHistory){
 return !!h&&/^0x[0-9a-f]{40}$/.test(h.address)&&STOCK_CHART_RANGES.includes(h.range)&&Array.isArray(h.points)&&h.points.length<=1196&&Number.isFinite(h.fetchedAt)&&h.fetchedAt>0&&h.fetchedAt<=Date.now()+5000&&h.source===(isBaseShare(h.address)?'CoinGecko':'OKX')&&!h.points.some((p,i)=>!Number.isFinite(p.usd)||p.usd<=0||!Number.isSafeInteger(p.time)||p.time<=0||p.time>h.fetchedAt||i>0&&p.time<=h.points[i-1].time)
}
try{
 const saved=JSON.parse(localStorage.getItem(storageKey)||'[]')
 if(Array.isArray(saved))for(const h of saved.slice(-12))if(valid(h)&&Date.now()-h.fetchedAt<86400_000)cache.set(h.address+':'+h.range,h)
}catch{/* Invalid or unavailable storage never blocks a fresh history read. */}
export function prefetchStockHistory(address:string){void read(address.toLowerCase(),'1D').catch(()=>{})}
async function read(address:string,range:StockChartRange){
 const key=address+':'+range,old=cache.get(key)
 if(old&&Date.now()-old.fetchedAt<(range==='1D'?60_000:300_000))return old
 if(pending.has(key))return pending.get(key)!
 if(Date.now()-(attempts.get(key)||0)<30_000){if(old)return old;throw Error('Please try again shortly.')}
 attempts.set(key,Date.now())
 const task=(async()=>{
  const response=await fetch(pocketApiUrl(isBaseShare(address)?'/api/pocket/stocks/base/history':'/api/pocket/xstocks/history')+'?'+new URLSearchParams({address,range}),{signal:AbortSignal.timeout(20_000)})
  const body=await response.json(),h=body.history as StockHistory
  if(!response.ok||!body.ok||h?.address!==address||h.range!==range||!Array.isArray(h.points)||h.points.length>1196||!Number.isFinite(h.fetchedAt)||h.fetchedAt>Date.now()+5000||h.source!==(isBaseShare(address)?'CoinGecko':'OKX'))throw Error('Price history is temporarily unavailable.')
  if(h.points.some((p,i)=>!Number.isFinite(p.usd)||p.usd<=0||!Number.isSafeInteger(p.time)||p.time<=0||p.time>h.fetchedAt||i>0&&p.time<=h.points[i-1].time))throw Error('Invalid price history.')
  cache.delete(key);cache.set(key,h)
  try{localStorage.setItem(storageKey,JSON.stringify([...cache.values()].slice(-12)))}catch{/* In-memory history remains available. */}
  if(cache.size>60)cache.delete(cache.keys().next().value!)
  if(attempts.size>120)attempts.delete(attempts.keys().next().value!)
  return h
 })().finally(()=>pending.delete(key))
 pending.set(key,task);return task
}
export default function usePocketStockHistory(address:string,range:StockChartRange){
 address=address.toLowerCase()
 const key=address+':'+range
 const [revision,setRevision]=useState(0),[state,setState]=useState<{key:string;busy:boolean;error:string}>({key:'',busy:false,error:''})
 useEffect(()=>{
  let disposed=false,running=false
  const load=async()=>{
   if(running||document.visibilityState==='hidden')return
   running=true;setState({key,busy:true,error:''})
   try{await read(address,range);if(!disposed)setState({key,busy:false,error:''})}
   catch{if(!disposed)setState({key,busy:false,error:'Price history is temporarily unavailable.'})}
   finally{running=false}
  }
  void load()
  const timer=window.setInterval(load,60_000)
  document.addEventListener('visibilitychange',load)
  return()=>{disposed=true;clearInterval(timer);document.removeEventListener('visibilitychange',load)}
 },[key,revision])
 return {history:cache.get(key),busy:state.key!==key||state.busy,error:state.key===key?state.error:'',retry:()=>setRevision(n=>n+1)}
}
