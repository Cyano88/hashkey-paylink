import {useEffect,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'

type Volume={symbol:string;volume:number;observedAt:number}
const fresh=(r:Volume)=>typeof r?.symbol==='string'&&Number.isFinite(r.volume)&&r.volume>0&&
  Number.isFinite(r.observedAt)&&r.observedAt>Date.now()-900_000&&r.observedAt<=Date.now()+30_000
const key='pocket:xstocks:rankings:v1'
let cached:Volume[]=[],lastRead=0
try{
 const saved=JSON.parse(localStorage.getItem(key)||'[]')
 if(Array.isArray(saved))cached=saved.filter(fresh)
}catch{/* Storage is optional. */}
export default function useStockVolumes(active:boolean){
 const [rows,setRows]=useState(()=>cached.filter(fresh))
 const [loading,setLoading]=useState(active&&lastRead===0)
 useEffect(()=>{
  if(!active)return
  let disposed=false,running=false
  let controller:AbortController|undefined
  async function refresh(){
   if(document.hidden||running)return
   if(cached.filter(fresh).length>=2&&Date.now()-lastRead<300_000){setRows(cached.filter(fresh));setLoading(false);return}
   running=true
   setLoading(true)
   controller=new AbortController()
   const timeout=window.setTimeout(()=>controller?.abort(),8000)
   try{
    const res=await fetch(pocketApiUrl('/api/pocket/xstocks/volume'),{signal:controller.signal})
    if(!res.ok)return
    const data=await res.json()
    if(!disposed&&Array.isArray(data.rows)){
     const incoming=data.rows.filter(fresh)
     if(incoming.length>=2){
      cached=incoming
      lastRead=Date.now()
      try{localStorage.setItem(key,JSON.stringify(cached))}catch{/* Keep the memory cache. */}
     }
    }
   }catch{/* Keep recent results through temporary network failures. */}
   finally{clearTimeout(timeout);running=false;if(!disposed){setRows(cached.filter(fresh));setLoading(false)}}
  }
  void refresh()
  const timer=window.setInterval(refresh,60000)
  document.addEventListener('visibilitychange',refresh)
  return()=>{disposed=true;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
 },[active])
 return {rows:rows.length>=2?rows:[],loading}
}
