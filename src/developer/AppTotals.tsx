import {useEffect,useRef,useState} from 'react'
import {usePrivy} from '@privy-io/react-auth'

type Totals={orders:number;paidUsd:string|null;incomplete:boolean;asOf:number}
type Token=()=>Promise<string|null>
const recent=new Map<string,Totals>()
const pending=new Map<string,Promise<Totals>>()
const keyFor=(owner:string,app:string)=>JSON.stringify([owner,app])
function cached(key:string){
  const entry=recent.get(key)
  return entry&&Date.now()-entry.asOf<300000?entry:undefined
}
function readTotals(owner:string,projectId:string,token:Token){
  const key=keyFor(owner,projectId)
  const existing=pending.get(key)
  if(existing)return existing
  const task=(async()=>{
    const access=await token()
    if(!access)throw Error()
    const query=new URLSearchParams({resource:'payment-totals',projectId})
    const response=await fetch('/api/developer-projects?'+query,{headers:{authorization:'Bearer '+access},cache:'no-store',signal:AbortSignal.timeout(30000)})
    const data=await response.json()
    if(!response.ok||!data.ok||!Number.isSafeInteger(data.orders)||data.orders<0||
       (data.paidUsd!==null&&!/^\d+\.\d{2}$/.test(data.paidUsd)))throw Error()
    const value={orders:data.orders,paidUsd:data.paidUsd,incomplete:!!data.incomplete,asOf:Date.now()}
    if(recent.size>=100)recent.delete(recent.keys().next().value!)
    recent.set(key,value)
    return value
  })().finally(()=>pending.delete(key))
  pending.set(key,task)
  return task
}
export function primeTotals(owner:string|undefined,projectId:string,token:Token){
  if(owner&&!cached(keyFor(owner,projectId)))void readTotals(owner,projectId,token).catch(()=>{})
}
function dollars(amount:string){
  const [whole,fraction]=amount.split('.')
  return '$'+BigInt(whole).toLocaleString('en-US')+'.'+fraction
}
export default function AppTotals({projectId}:{projectId:string}){
  const {user,getAccessToken}=usePrivy()
  const owner=user?.id??''
  const key=keyFor(owner,projectId)
  const token=useRef(getAccessToken)
  token.current=getAccessToken
  const [state,setState]=useState<{key:string;value?:Totals;failed?:boolean}>()
  const value=state?.key===key?state.value:cached(key)
  const failed=state?.key===key&&state.failed
  useEffect(()=>{
    if(!owner)return
    let active=true
    function refresh(){
      if(document.hidden)return
      void readTotals(owner,projectId,token.current).then(value=>{
        if(active)setState({key,value})
      },()=>{if(active)setState({key,value:cached(key),failed:true})})
    }
    refresh()
    document.addEventListener('visibilitychange',refresh)
    return ()=>{active=false;document.removeEventListener('visibilitychange',refresh)}
  },[owner,projectId,key])
  const placeholder=failed?'Unavailable':<span className="metric-placeholder" aria-hidden="true"/>
  return <div className="app-metrics" aria-busy={!value&&!failed}>
    <dl>
      <div><dt>Total orders</dt><dd>{value?value.orders.toLocaleString():placeholder}</dd></div>
      <div><dt>Paid volume (USD)</dt><dd>{value?value.paidUsd===null?'Unconfirmed':dollars(value.paidUsd):placeholder}</dd></div>
    </dl>
    <div className="metric-notes">
      {value?.incomplete&&<p className="volume-note">Only confirmed amounts are included.</p>}
      {failed&&value&&<p className="volume-note">Last known totals. Refresh failed.</p>}
    </div>
  </div>
}
