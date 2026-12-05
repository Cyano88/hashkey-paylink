import {useEffect,useRef,useState} from 'react'
import {QRCodeSVG} from 'qrcode.react'
import type {PredictionRow,PredictionValue} from '../hooks/usePocketPredictionValue'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketProfile from '../hooks/usePocketProfile'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketBottomSheet from './PocketBottomSheet'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketAvatar from './PocketAvatar'
import PocketTransactionDetails from './PocketTransactionDetails'
import {Copy,CheckCheck,Eye,EyeOff} from './PocketIcons'

const usd=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD'})
const activityLabels:Record<string,string>={buy_yes:'Bought Yes',buy_no:'Bought No',sell_yes:'Sold Yes',sell_no:'Sold No',redeem_yes:'Payout received',redeem_no:'Payout received',burn_yes:'Settled at zero',burn_no:'Settled at zero'}
export default function PocketPredictionFunds({onPredict,value,visible,toggle}:{onPredict:()=>void;value:PredictionValue;visible:boolean;toggle:()=>void}){
  const {address,usdc,cash,positions,resolved}=value
  const identity=usePocketIdentity()
  const profile=usePocketProfile(identity).profile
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
  async function copy(){if(address)try{await navigator.clipboard.writeText(address);setCopyState('Copied')}catch{setCopyState('Could not copy address')}}
  return <section className="space-y-5">
    <div className="flex items-center gap-2"><PocketAvatar avatarId={profile?.avatarId} className="h-7 w-7"/><span className="text-sm font-semibold">{profile?.resolvedName||'Pocket profile'}</span></div>
    <div><p className="text-sm text-gray-600 dark:text-gray-400">Portfolio value</p><div className="flex items-center gap-2"><p className="text-3xl font-semibold tracking-tight tabular-nums">{value.total===null&&(!resolved||positions===undefined||cash===undefined)&&visible?<PocketAmountShimmer/>:amount(value.total)}</p>
      <button className="grid h-11 w-11 place-items-center" onClick={toggle} aria-label={visible?'Hide balances':'Show balances'}>{visible?<Eye className="h-4 w-4"/>:<EyeOff className="h-4 w-4"/>}</button></div></div>
    <PocketTransactionDetails rows={[[ 'Available to predict',amount(usdc,'USDC')],['Open predictions',amount(positions)],['Settled payouts',amount(cash,'CASH')]]}/>
    <div className="grid grid-cols-2 gap-3"><button disabled={!address} className="pocket-cta-primary w-full" onClick={onPredict}>Make a prediction</button><button disabled aria-describedby="withdrawal-status" className="min-h-12 rounded-full bg-gray-100 text-sm font-semibold opacity-50 dark:bg-neutral-900">Withdraw</button></div>
    <p id="withdrawal-status" className="text-xs text-gray-500 dark:text-gray-400">{cash===0?'No settled CASH to withdraw.':'CASH withdrawals to Solana USDC are not available yet.'}</p>
    <button disabled={!address} className="min-h-11 text-sm font-semibold" onClick={()=>setReceive(true)}>Receive from another wallet</button>
    <div className="flex gap-2" aria-label="Portfolio views">{['Predictions','Activity'].map((label,i)=><button key={label} aria-pressed={activity===Boolean(i)} onClick={()=>setActivity(Boolean(i))} className={'min-h-11 rounded-full px-4 text-sm font-semibold '+(activity===Boolean(i)?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')}>{label}</button>)}</div>
    {list?.length?<ul className="divide-y divide-gray-100 dark:divide-neutral-800">{list.map(item=><li key={item.id} className="flex items-center justify-between gap-3 py-3"><div><p className="text-sm font-semibold">{item.title}</p><p className="text-xs text-gray-500">{activity?(activityLabels[item.side]||'Market activity'):(item.side==='yes'?'Yes':'No')}{activity&&item.time?' · '+new Date(item.time*1000).toLocaleDateString():''}</p></div><span className="text-sm font-semibold">{amount(item.usd)}</span></li>)}</ul>:<div className="py-6 text-center text-sm text-gray-500">{list?(activity?'No recent activity':'No open predictions'):missing?'Could not load '+(activity?'activity.':'predictions.'):<PocketAmountShimmer/>}</div>}
    {receive&&address&&<PocketBottomSheet title="Receive USDC" onClose={()=>{setReceive(false);setCopyState('')}}>
      <div className="text-center"><h2 className="mb-5 text-base font-semibold tracking-[-0.025em]">Receive USDC</h2>
      <div className="mx-auto w-fit rounded-[24px] bg-white p-4"><QRCodeSVG value={address} size={200}/></div>
      <p className="mt-5 select-all break-all text-xs font-semibold leading-5 text-gray-600 dark:text-gray-300">{address}</p>
      <p className="mt-3 text-xs text-gray-500">Send USDC on Solana only.</p>
      {copyState&&copyState!=='Copied'&&<p role="status">{copyState}</p>}
      <button className="pocket-cta-primary mt-5 w-full" onClick={()=>void copy()}>{copyState==='Copied'?<CheckCheck className="h-4 w-4"/>:<Copy className="h-4 w-4"/>}{copyState==='Copied'?'Copied':'Copy address'}</button></div>
    </PocketBottomSheet>}
  </section>
}
