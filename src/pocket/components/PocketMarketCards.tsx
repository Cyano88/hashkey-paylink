import {useEffect,useRef,useState} from 'react'
import {ChevronRight} from './PocketIcons'
import {PocketPredictionMarketsSkeleton} from './PocketPredictionLoading'
import {pocketPredictionWindow} from '../lib/pocketPredictionTime'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'

export type MarketCard={ticker:string;series:string;asset:string;minutes:number;opensAt:number;closesAt:number;yesAsk:string|null;noAsk:string|null}
export const assetNames:Record<string,string>={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',XRP:'XRP',HYPE:'Hyperliquid'}
export const durationLabel=(minutes:number)=>minutes%60===0?minutes/60+' hr':minutes+' min'
export function outcomeCents(raw:string|null|undefined){
  if(raw==null||String(raw).trim()==='')return ''
  const cents=Number(raw)*100
  if(!Number.isFinite(cents)||cents<0||cents>100)return ''
  if(cents>0&&cents<1)return '<1\u00a2'
  if(cents>99&&cents<100)return '>99\u00a2'
  return Math.round(cents)+'\u00a2'
}
export default function PocketMarketCards({readToken,filter,onFilter,onOpen}:{readToken:()=>Promise<string|null>;filter:number;onFilter:(n:number)=>void;onOpen:(card:MarketCard)=>void}){
  const [cards,setCards]=useState<MarketCard[]|null>(null)
  const [error,setError]=useState(false)
  const token=useRef(readToken)
  useEffect(()=>{token.current=readToken},[readToken])
  useEffect(()=>{
    const request=new AbortController()
    let timer:ReturnType<typeof setTimeout>,busy=false
    async function refresh(){
      clearTimeout(timer)
      if(document.hidden||busy||request.signal.aborted)return
      busy=true
      let delay=15000
      try{
        const auth=await token.current()
        if(!auth)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view=markets'),{signal:request.signal,headers:{authorization:'Bearer '+auth},cache:'no-store'})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!Array.isArray(data.cards))throw Error()
        const active:MarketCard[]=data.cards.filter((c:MarketCard)=>assetNames[c.asset]&&c.closesAt*1000>Date.now())
        if(request.signal.aborted)return
        setCards(active);setError(false)
        delay=Math.max(1000,Math.min(delay,...active.map(c=>c.closesAt*1000-Date.now()+150)))
      }catch{if(!request.signal.aborted)setError(true)}
      finally{busy=false;if(!document.hidden&&!request.signal.aborted)timer=setTimeout(refresh,delay)}
    }
    const visibility=()=>{clearTimeout(timer);if(!document.hidden)void refresh()}
    void refresh();document.addEventListener('visibilitychange',visibility)
    return ()=>{request.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility)}
  },[])
  const durations=[...new Set(cards?.map(c=>c.minutes))].sort((a,b)=>a-b)
  const selected=cards&&durations.includes(filter)?filter:0
  const list=cards?.filter(c=>(!selected||c.minutes===selected)&&c.closesAt*1000>Date.now())
  return <section className="space-y-3">
    {cards&&<div aria-label="Market duration" className="flex flex-wrap gap-2">{[0,...durations].map(n=><button key={n} className={'min-h-11 rounded-full px-4 text-sm font-semibold '+(n===selected?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')} aria-pressed={n===selected} onClick={()=>onFilter(n)}>{n?durationLabel(n):'All'}</button>)}</div>}
    {error&&<p role="status" className="text-sm text-gray-500">Market prices are temporarily unavailable.</p>}
    {!cards&&!error&&<PocketPredictionMarketsSkeleton/>}
    {list?.length===0&&!error&&<p className="text-sm text-gray-500">No open markets right now.</p>}
    {list?.map(c=><button key={c.ticker} onClick={()=>{if(Date.now()<c.closesAt*1000)onOpen(c)}} aria-label={assetNames[c.asset]+', '+durationLabel(c.minutes)+' market'} className="block w-full rounded-2xl border border-gray-200 bg-gradient-to-br from-white via-gray-50 to-emerald-50/40 p-4 text-left shadow-sm transition-colors dark:border-neutral-800 dark:from-[#141616] dark:via-[#171717] dark:to-[#121b17] dark:shadow-none">
      <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-3"><PocketPredictionAssetIcon asset={c.asset} size={36}/><h2 className="truncate text-base font-semibold tracking-tight">{assetNames[c.asset]} <span className="text-gray-500">&middot;</span> {durationLabel(c.minutes)}</h2></span><ChevronRight className="h-4 w-4 shrink-0 text-gray-500"/></div>
      <p className="mb-3 mt-1 text-xs text-gray-600 dark:text-gray-400">{pocketPredictionWindow(c.opensAt,c.closesAt)}</p>
      {[['Up',c.yesAsk],['Down',c.noAsk]].map(([label,price])=><div key={label} className="flex min-h-9 items-center justify-between text-sm"><span>{label}</span><span className={'rounded-full px-3 py-1 font-semibold tabular-nums '+(label==='Up'?'text-emerald-800 bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300':'text-rose-800 bg-rose-100 dark:bg-rose-950 dark:text-rose-300')}>{outcomeCents(price)||'No offer'}</span></div>)}
    </button>)}
  </section>
}
