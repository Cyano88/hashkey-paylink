import {useEffect,useRef,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'

type SolQuote={asset:string;price:number;time:number}
let cached:SolQuote|undefined
function fresh(q?:SolQuote){
  return q?.asset==='SOL'&&Number.isFinite(q.price)&&q.price>0&&Number.isSafeInteger(q.time)&&q.time<=Date.now()+5000&&Date.now()-q.time<60000
}
export function rememberSolRate(rows:SolQuote[]){
  const sol=rows.find(fresh)
  if(sol&&(!fresh(cached)||sol.time>=cached!.time))cached=sol
}
export function usePredictionSolRate(active:boolean,getToken?:()=>Promise<string|null>){
  const token=useRef(getToken)
  token.current=getToken
  const [,render]=useState(0)
  useEffect(()=>{
    if(!active)return
    const controller=new AbortController()
    const timeout=setTimeout(()=>controller.abort(),6000)
    async function read(){
      if(fresh(cached))return
      const auth=await token.current?.()
      if(!auth||controller.signal.aborted)return
      const res=await fetch(pocketApiUrl('/api/pocket/world/preview?view=tape'),{headers:{authorization:'Bearer '+auth},signal:controller.signal,cache:'no-store'})
      if(!res.ok)return
      const data=await res.json()
      if(!controller.signal.aborted&&Array.isArray(data.quotes)){rememberSolRate(data.quotes);render(n=>n+1)}
    }
    void read().catch(()=>{}).finally(()=>clearTimeout(timeout))
    const timer=setInterval(()=>render(n=>n+1),5000)
    return ()=>{controller.abort();clearTimeout(timeout);clearInterval(timer)}
  },[active])
  return fresh(cached)?cached!.price:null
}
