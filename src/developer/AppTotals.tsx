import {useEffect,useRef,useState} from 'react'
import {usePrivy} from '@privy-io/react-auth'

type Totals={orders:number;volume:{asset:string;amount:string}[];incomplete:boolean}
export default function AppTotals({projectId}:{projectId:string}){
  const {user,getAccessToken}=usePrivy()
  const token=useRef(getAccessToken)
  token.current=getAccessToken
  const [result,setResult]=useState<Totals|null>()
  useEffect(()=>{
    const controller=new AbortController()
    setResult(undefined)
    async function load(){
      try{
        const access=await token.current()
        if(!access)throw Error()
        const query=new URLSearchParams({resource:'payment-totals',projectId})
        const response=await fetch('/api/developer-projects?'+query,{headers:{authorization:'Bearer '+access},cache:'no-store',signal:controller.signal})
        const data=await response.json()
        if(!response.ok||!data.ok||!Array.isArray(data.volume)||!Number.isInteger(data.orders))throw Error()
        if(!controller.signal.aborted)setResult(data)
      }catch{if(!controller.signal.aborted)setResult(null)}
    }
    void load()
    return ()=>controller.abort()
  },[projectId,user?.id])
  const placeholder=result===null?'Unavailable':'Loading…'
  return <div className="my-5" title="Live payment history. Volume includes confirmed paid orders only.">
    <dl className="grid grid-cols-[1fr_1.6fr] gap-4 text-xs text-gray-500">
      <div><dt>Total orders</dt><dd className="mt-2 text-base font-semibold tabular-nums text-gray-950 dark:text-white">{result?result.orders.toLocaleString():placeholder}</dd></div>
      <div><dt>Paid volume</dt><dd className="mt-2 break-words text-base font-semibold tabular-nums text-gray-950 dark:text-white">{result?result.volume.map(v=>v.amount+' '+v.asset).join(' · ')||(result.incomplete?'Unconfirmed':'0'):placeholder}</dd></div>
    </dl>
    {result?.incomplete&&<p className="mt-2 text-xs text-gray-500">Volume excludes orders with incomplete records.</p>}
  </div>
}
