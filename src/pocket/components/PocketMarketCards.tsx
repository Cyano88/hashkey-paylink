import {yearContract,longTermMarketsEnabled} from '../lib/yearContract'
import PocketYearList from './PocketYearList'
﻿import {useEffect,useRef,useState} from 'react'
import {ChevronRight} from './PocketIcons'
import {PocketPredictionMarketsSkeleton} from './PocketPredictionLoading'
import {pocketPredictionWindow} from '../lib/pocketPredictionTime'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'

export type MarketCard={paused?:boolean;ticker:string;series:string;asset:string;minutes:number;opensAt:number;closesAt:number;yesAsk:string|null;noAsk:string|null}
export const assetNames:Record<string,string>={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',XRP:'XRP',NVDA:'NVIDIA',ZEC:'Zcash',ANT:'Anthropic',HYPE:'Hyperliquid'}
export const durationLabel=(minutes:number)=>minutes%60===0?minutes/60+' hr':minutes+' min'
export function outcomeCents(raw:string|null|undefined){
  if(raw==null||String(raw).trim()==='')return ''
  const cents=Number(raw)*100
  if(!Number.isFinite(cents)||cents<0||cents>100)return ''
  if(cents>0&&cents<1)return '<1\u00a2'
  if(cents>99&&cents<100)return '>99\u00a2'
  return Math.round(cents)+'\u00a2'
}
export default function PocketMarketCards({expanded,onExpand,enabled,snapshot,search,readToken,filter,onFilter,onOpen}:{expanded:string;onExpand:(v:string)=>void;enabled:boolean;snapshot:{current:{cards:MarketCard[];at:number}|null};search:string;readToken:()=>Promise<string|null>;filter:number;onFilter:(n:number)=>void;onOpen:(card:MarketCard)=>void}){
  const long=longTermMarketsEnabled&&filter===-1
  const [cards,setCards]=useState<MarketCard[]|null>(()=>{
    const saved=snapshot.current
    if(!saved||Date.now()-saved.at>120000)return null
    const open=saved.cards.filter(c=>c.closesAt*1000>Date.now())
    return open.length?open:null
  })
  const [awaitingPrices,setAwaitingPrices]=useState(()=>!!snapshot.current&&Date.now()-snapshot.current.at>15000)
  const [partial,setPartial]=useState(false)
  const [error,setError]=useState(false)
  const retry=useRef<()=>void>(()=>{})
  const token=useRef(readToken)
  useEffect(()=>{token.current=readToken},[readToken])
  useEffect(()=>{
    if(!enabled)return
    const request=new AbortController()
    let timer:ReturnType<typeof setTimeout>,busy=false,failures=0
    async function refresh(){
      clearTimeout(timer)
      if(document.hidden||busy||request.signal.aborted)return
      busy=true
      let delay=15000
      const attempt=new AbortController()
      const stop=()=>attempt.abort()
      request.signal.addEventListener('abort',stop)
      const timeout=setTimeout(stop,16000)
      try{
        const auth=await token.current()
        if(!auth||attempt.signal.aborted)throw Error()
        const r=await fetch(pocketApiUrl('/api/pocket/world/preview?view='+(long?'long':'markets&equities=2')),{signal:attempt.signal,headers:{authorization:'Bearer '+auth},cache:'no-store'})
        if(!r.ok)throw Error()
        const data=await r.json()
        if(!Array.isArray(data.cards))throw Error()
        const paused:MarketCard[]=Array.isArray(data.paused)?data.paused.map((c:MarketCard)=>({...c,paused:true,yesAsk:null,noAsk:null})):[]
        const active:MarketCard[]=long?data.cards.flatMap((row:MarketCard)=>{
          const c=yearContract(row.ticker)
          return c&&row.closesAt*1000>Date.now()?[{...row,asset:c.asset,minutes:-1}]:[]
        }):[...data.cards,...paused].filter((c:MarketCard)=>!yearContract(c.ticker)&&assetNames[c.asset]&&c.closesAt*1000>Date.now())
        if(request.signal.aborted)return
        if(!long)active.sort((a,b)=>a.minutes-b.minutes||a.asset.localeCompare(b.asset))
        failures=0; snapshot.current={cards:active,at:Date.now()}
        setCards(active);setAwaitingPrices(false);setError(false);setPartial(data.partial===true)
        delay=Math.max(1000,Math.min(delay,...active.map(c=>c.closesAt*1000-Date.now()+150)))
      }catch{
        if(!request.signal.aborted)setError(true)
        delay=Math.min(30000,1500*2**Math.min(failures++,5))
      }
      finally{clearTimeout(timeout);request.signal.removeEventListener('abort',stop);busy=false;if(!document.hidden&&!request.signal.aborted)timer=setTimeout(refresh,delay)}
    }
    const visibility=()=>{clearTimeout(timer);if(!document.hidden)void refresh()}
    const online=()=>{failures=0;void refresh()}
    retry.current=online
    window.addEventListener('online',online)
    void refresh();document.addEventListener('visibilitychange',visibility)
    return ()=>{window.removeEventListener('online',online);request.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility)}
  },[enabled,long])
  const [,expire]=useState(0)
  useEffect(()=>{
    const now=Date.now()
    const next=Math.min(...(cards??[]).map(c=>c.closesAt*1000).filter(t=>t>now))
    if(!Number.isFinite(next))return
    const timer=setTimeout(()=>expire(v=>v+1),next-now+10)
    return ()=>clearTimeout(timer)
  })
  const term=search.trim().toLowerCase()
  const durations=longTermMarketsEnabled?[5,15,60,-1]:[5,15,60]
  const selected=durations.includes(filter)?filter:0
  const list=long?undefined:cards?.filter(c=>(!selected||c.minutes===selected)&&c.closesAt*1000>Date.now()&&
    (!term||assetNames[c.asset].toLowerCase().includes(term)||c.asset.toLowerCase().includes(term)))
  return <section className="space-y-3">
    {<div aria-label="Market duration" className="flex flex-wrap gap-1">{[0,...durations].map(n=><button key={n} className={'min-h-11 rounded-full whitespace-nowrap px-1.5 min-[390px]:px-2.5 text-xs min-[390px]:text-sm font-semibold '+(n===selected?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')} aria-pressed={n===selected} onClick={()=>onFilter(n)}>{n===-1?'Long term':n?durationLabel(n):'All'}</button>)}</div>}
    {error&&<p role="status" className="text-sm text-gray-500">Reconnecting to markets</p>}
    {!cards&&<>{error&&<button type="button" className="min-h-11 text-sm font-semibold" onClick={()=>retry.current()}>Try again</button>}<PocketPredictionMarketsSkeleton/></>}
    {partial&&!error&&<p role="status" className="text-xs text-gray-500">Some markets are still loading.</p>}
    {long&&cards&&<PocketYearList cards={cards.filter(c=>c.closesAt*1000>Date.now())} stale={error||awaitingPrices} term={term} expanded={expanded} onExpand={onExpand} onOpen={onOpen}/>}
    {list?.length===0&&!error&&<p className="text-sm text-gray-500">{term?(selected?'No matches for this duration. Try All.':'No markets match your search.'):'No open markets right now.'}</p>}
    {list?.map(c=><button key={c.ticker} onClick={()=>{if(Date.now()<c.closesAt*1000)onOpen(c)}} aria-label={assetNames[c.asset]+', '+durationLabel(c.minutes)+' market'+(c.paused?', waiting for quotes':'')} className="block w-full rounded-2xl border border-gray-200 bg-gradient-to-br from-white via-gray-50 to-emerald-50/40 p-4 text-left shadow-sm transition-colors dark:border-neutral-800 dark:from-[#141616] dark:via-[#171717] dark:to-[#121b17] dark:shadow-none">
      <div className="flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-3"><PocketPredictionAssetIcon asset={c.asset} size={36}/><h2 className="truncate text-base font-semibold tracking-tight">{assetNames[c.asset]} <span className="text-gray-500">&middot;</span> {durationLabel(c.minutes)}</h2></span><ChevronRight className="h-4 w-4 shrink-0 text-gray-500"/></div>
      <p className="mb-3 mt-1 text-xs text-gray-600 dark:text-gray-400">{pocketPredictionWindow(c.opensAt,c.closesAt)}</p>
      {error||awaitingPrices?<p className="py-5 text-sm text-gray-500">Waiting for fresh prices</p>:c.paused?<div className="flex min-h-[72px] items-center justify-between gap-2 text-sm"><span className="text-gray-600 dark:text-gray-400">Waiting for quotes</span><span className="font-medium">Market pulse</span></div>:[['Up',c.yesAsk],['Down',c.noAsk]].map(([label,price])=><div key={label} className="flex min-h-9 items-center justify-between text-sm"><span>{label}</span><span className={'rounded-full px-3 py-1 font-semibold tabular-nums '+(label==='Up'?'text-emerald-800 bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300':'text-rose-800 bg-rose-100 dark:bg-rose-950 dark:text-rose-300')}>{outcomeCents(price)||'No offer'}</span></div>)}
    </button>)}
  </section>
}
