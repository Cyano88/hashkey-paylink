import {useEffect,useRef,useState} from 'react'
import {QRCodeSVG} from 'qrcode.react'
import type {PredictionRow,PredictionValue} from '../hooks/usePocketPredictionValue'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketTransactionDetails from './PocketTransactionDetails'
import {Copy,CheckCheck,Eye,EyeOff} from './PocketIcons'

const usd=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD'})
const activityLabels:Record<string,string>={buy_yes:'Bought Up',buy_no:'Bought Down',sell_yes:'Sold Up',sell_no:'Sold Down',won:'Won',lost:'Lost'}
export default function PocketPredictionFunds({onPredict,onOpenPosition,value,visible,toggle}:{onPredict:()=>void;onOpenPosition:(ticker:string)=>void;value:PredictionValue;visible:boolean;toggle:()=>void}){
  const {address,usdc,cash,positions,openPnl,resolved}=value
  const identity=usePocketIdentity()
  const reader=useRef(identity.getAccessToken)
  useEffect(()=>{reader.current=identity.getAccessToken},[identity.getAccessToken])
  const [activity,setActivity]=useState(false)
  const [result,setResult]=useState<{owner:string;items:PredictionRow[]|null}>()
  const [receive,setReceive]=useState(false)
  const [copyState,setCopyState]=useState('')
  useEffect(()=>{
    if(!activity||!address)return
    const request=new AbortController()
    const owner=address
    async function load(){
      try{
        const token=await reader.current()
        if(!token)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view=activity&wallet='+encodeURIComponent(owner)),{headers:{authorization:'Bearer '+token},signal:request.signal,cache:'no-store'})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!Array.isArray(data.items))throw Error()
        if(!request.signal.aborted)setResult({owner,items:data.items})
      }catch{if(!request.signal.aborted)setResult({owner,items:null})}
    }
    void load();return ()=>request.abort()
  },[activity,address])
  const list=activity?(result?.owner===address?result?.items:undefined):value.items
  const missing=(!address&&resolved)||(activity?list===null:positions===null&&!list)
  function amount(n:number|null|undefined,symbol?:string){
    if(!visible)return String.fromCharCode(0x2022).repeat(4)
    if(typeof n==='number')return symbol?formatPocketAssetAmount(n,symbol)+' '+symbol:usd(n)
    return n===null||(!address&&resolved)?'Unavailable':<PocketAmountShimmer/>
  }
  function pnl(n:number|null|undefined){
    if(!visible)return String.fromCharCode(0x2022).repeat(4)
    if(typeof n==='number')return (n>0?'+':n<0?'-':'')+usd(Math.abs(n))
    return n===null||(!address&&resolved)?'Unavailable':<PocketAmountShimmer/>
  }
  function pnlValue(n:number|null|undefined){
    const tone=typeof n==='number'&&n>0?'text-[#008858] dark:text-[#00df91]':typeof n==='number'&&n<0?'text-[#c6324c] dark:text-[#ff6680]':''
    return <span className={tone}>{pnl(n)}</span>
  }
  async function copy(){if(address)try{await navigator.clipboard.writeText(address);setCopyState('Copied')}catch{setCopyState('Could not copy address')}}
  return <section className="space-y-5">
    <div><p className="text-sm text-gray-600 dark:text-gray-400">Portfolio value</p><div className="flex items-center gap-2"><p className="text-3xl font-semibold tracking-tight tabular-nums">{value.total===null&&(!resolved||positions===undefined||cash===undefined)&&visible?<PocketAmountShimmer/>:amount(value.total)}</p>
      <button className="grid h-11 w-11 place-items-center" onClick={toggle} aria-label={visible?'Hide balances':'Show balances'}>{visible?<Eye className="h-4 w-4"/>:<EyeOff className="h-4 w-4"/>}</button></div></div>
    <PocketTransactionDetails rows={[[ 'Available to predict',amount(usdc,'USDC')],['Open P&L',pnlValue(openPnl)],['Settled CASH',amount(cash,'CASH')]]}/>
    <button type="button" className="pocket-cta-primary w-full" onClick={onPredict}>Predict the market</button>
    <button disabled={!address} className="min-h-11 text-sm font-semibold" onClick={()=>setReceive(true)}>Receive from another wallet</button>
    <div className="flex gap-2" aria-label="Portfolio views">{['Predictions','Activity'].map((label,i)=><button key={label} aria-pressed={activity===Boolean(i)} onClick={()=>setActivity(Boolean(i))} className={'min-h-11 rounded-full px-4 text-sm font-semibold '+(activity===Boolean(i)?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')}>{label}</button>)}</div>
    {list?.length?<ul className="divide-y divide-gray-100 dark:divide-neutral-800">{list.map(item=>{
      const resultTone=item.result==='won'?'text-[#008858] dark:text-[#00df91]':item.result==='lost'?'text-[#c6324c] dark:text-[#ff6680]':''
      const label=item.result?'Settled · '+activityLabels[item.result]:activity?(activityLabels[item.side]||'Market activity'):(item.side==='yes'?'Up':'Down')
      const value=activity?(item.result?pnl(item.pnlUsd):amount(item.usd)):<span className="flex flex-col items-end"><span className="text-gray-950 dark:text-white">{amount(item.usd)}</span><span className="mt-0.5 text-xs">{pnl(item.pnlUsd)}</span></span>
      return <li key={item.id} className="flex items-center justify-between gap-3 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{item.title}</p><p className={'text-xs '+(resultTone||'text-gray-500 dark:text-gray-400')}>{label}{activity&&item.time?' · '+new Date(item.time*1000).toLocaleDateString():''}</p>{!activity&&item.sellable&&item.ticker&&<button type="button" className="mt-1 min-h-9 text-xs font-semibold text-blue-700 dark:text-blue-300" onClick={()=>onOpenPosition(item.ticker!)}>Open market</button>}</div><span className={'shrink-0 text-sm font-semibold tabular-nums '+(resultTone||(typeof item.pnlUsd==='number'&&item.pnlUsd>0?'text-[#008858] dark:text-[#00df91]':typeof item.pnlUsd==='number'&&item.pnlUsd<0?'text-[#c6324c] dark:text-[#ff6680]':''))}>{value}</span></li>
    })}</ul>:<div className="py-6 text-center text-sm text-gray-500">{list?(activity?'No recent activity':'No open predictions'):missing?'Could not load '+(activity?'activity.':'predictions.'):<PocketAmountShimmer/>}</div>}
    {receive&&address&&<PocketBottomSheet title="Receive USDC" onClose={()=>{setReceive(false);setCopyState('')}}>
      <div className="text-center"><h2 className="mb-5 text-base font-medium">Receive USDC</h2>
      <div className="mx-auto w-fit rounded-[24px] bg-white p-4"><QRCodeSVG value={address} size={200}/></div>
      <p className="mt-5 select-all break-all text-sm font-normal leading-5">{address}</p>
      <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">Send USDC on Solana only.</p>
      {copyState&&copyState!=='Copied'&&<p role="status">{copyState}</p>}
      <button className="pocket-cta-primary mt-5 w-full" onClick={()=>void copy()}>{copyState==='Copied'?<CheckCheck className="h-4 w-4"/>:<Copy className="h-4 w-4"/>}{copyState==='Copied'?'Copied':'Copy address'}</button></div>
    </PocketBottomSheet>}
  </section>
}
