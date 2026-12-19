import {useEffect,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBottomSheet from '../components/PocketBottomSheet'
import PocketQuoteTape from '../components/PocketQuoteTape'
import {ChevronRight} from '../components/PocketIcons'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {xStockNavPath,xStockPath} from '../lib/pocketRail'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {stockChangePercent,stockChangeTone} from '../lib/pocketStockChange'

const names={NVDAc:'NVIDIA',AAPLc:'Apple'}
type SymbolKey=keyof typeof names
type Market={symbol:SymbolKey;usd:number|null;change:number|null;volume:number|null;lastTradeAt:number|null}
type Position={symbol:SymbolKey;quantity:string;usd:number|null;lastTradeAt:number|null;pnl:{usd:number;percent:number}|null}
type Holdings={state:'ready';positions:Position[]}|{state:'empty'|'unlinked'|'error'}
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'})
const price=(v:number|null)=>v===null?'Unavailable':dollars.format(v)
const caption='text-[13px] font-medium leading-[18px] text-[#595959] dark:text-[#a3a3a3]'
const endpoint=(name:string)=>pocketApiUrl('/api/pocket/stocks/base/'+name)

export default function PocketBaseStocksPage(){
  const navigate=useNavigate()
  const {user,authenticated,getAccessToken}=usePocketIdentity()
  const owner=authenticated?user?.id:undefined
  const [quotes,setQuotes]=useState<Market[]>()
  const [selected,select]=useState<SymbolKey>()
  const [portfolio,setPortfolio]=useState<{owner:string;data:Holdings}>()
  const [retry,refresh]=useState(0)
  const [failed,setFailed]=useState(false)
  const holdings=portfolio?.owner===owner?portfolio?.data:undefined

  useEffect(()=>{
    const controller=new AbortController()
    let running=false
    async function load(){
      if(document.hidden||running)return
      running=true
      try{
        const response=await fetch(endpoint('markets'),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9500)])})
        if(!response.ok)throw Error()
        const {items}=await response.json()
        if(!Array.isArray(items)||!items.length||items.some(q=>!Object.hasOwn(names,q.symbol)))throw Error()
        if(!controller.signal.aborted){setQuotes(items);setFailed(false)}
      }catch{if(!controller.signal.aborted)setFailed(true)}
      finally{running=false}
    }
    void load()
    const timer=setInterval(load,30000)
    document.addEventListener('visibilitychange',load)
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',load)}
  },[retry])

  useEffect(()=>{
    if(!owner)return
    const controller=new AbortController()
    async function load(id:string){
      try{
        const token=await getAccessToken()
        if(!token||controller.signal.aborted)throw Error()
        const response=await fetch(endpoint('portfolio'),{cache:'no-store',headers:{Authorization:'Bearer '+token},
          signal:AbortSignal.any([controller.signal,AbortSignal.timeout(16000)])})
        if(!response.ok)throw Error()
        const data:Holdings=await response.json()
        if(!controller.signal.aborted)setPortfolio({owner:id,data})
      }catch{if(!controller.signal.aborted)setPortfolio({owner:id,data:{state:'error'}})}
    }
    void load(owner)
    return ()=>controller.abort()
  },[owner,getAccessToken,retry])

  const detail=quotes?.find(q=>q.symbol===selected)
  const tape=(quotes??[]).flatMap(q=>q.change===null||q.usd===null?[]:[{asset:{name:names[q.symbol],symbol:q.symbol},price:price(q.usd),change:q.change}])
  const again=<button type="button" className="min-h-11 text-sm font-medium underline" onClick={()=>{setFailed(false);setPortfolio(undefined);refresh(n=>n+1)}}>Retry</button>
  return <PocketRouteShell active="home" rail="xstocks" refreshEnabled={false} onSelect={t=>navigate(xStockNavPath(t))}
    fixedHeader={<div data-bank-heading><PocketFlowHeader centered title="Stocks on Base" onBack={()=>navigate(xStockPath('home'),{replace:true})}/></div>}>
    <main className="space-y-5 text-[#171717] dark:text-[#f5f5f5]">
      {tape.length>1&&!failed&&<PocketQuoteTape items={tape} icon={()=>null} onOpen={a=>select(a.symbol)}/>}
      <section aria-label="Market prices">
        <div className={'flex justify-between pr-7 '+caption}><span>Tokenized stocks</span><span>Price / 24h</span></div>
        {!quotes&&!failed&&<div role="status" aria-label="Loading prices" className="my-5 h-20 animate-pulse rounded-xl bg-neutral-200 dark:bg-neutral-900"/>}
        {failed&&<div className={caption}>{quotes?'Prices delayed.':'Prices unavailable.'} {again}</div>}
        {quotes?.map(q=><button key={q.symbol} type="button" onClick={()=>select(q.symbol)} className="flex min-h-20 w-full items-center gap-3 border-b border-neutral-200 text-left text-[15px] font-medium dark:border-neutral-800">
          <span className="min-w-0 flex-1">{names[q.symbol]}<span className={'block '+caption}>{q.symbol}</span></span>
          <span className="max-w-[60%] text-right tabular-nums">{price(q.usd)}
            {q.change!==null&&<span className={'block text-[13px] '+stockChangeTone(q.change)}>{stockChangePercent(q.change)}</span>}
            {q.lastTradeAt!==null&&Date.now()-q.lastTradeAt>60000&&<span className={'block '+caption}>Last trade {new Date(q.lastTradeAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</span>}
          </span><ChevronRight className="h-4 w-4"/>
        </button>)}
        <a className={'inline-flex min-h-11 items-center gap-2 '+caption} href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">Market data by
          <img alt="CoinGecko" src="/brand/CG-Lockup-2.svg" className="w-20 dark:hidden"/><img alt="CoinGecko" src="/brand/CG-Lockup.svg" className="hidden w-20 dark:block"/>
        </a>
      </section>
      <section aria-label="Base holdings">
        <h2 className="mb-3 text-base font-semibold">Your holdings</h2>
        <div className={caption}>
          {!owner?'Sign in to see your holdings.':!holdings?<div role="status" aria-label="Loading holdings" className="h-5 w-40 animate-pulse rounded bg-neutral-200 dark:bg-neutral-900"/>:
            holdings.state==='unlinked'?'Connect your Base wallet to see holdings.':holdings.state==='empty'?'No Apple or NVIDIA tokens in your Base wallet.':
            holdings.state==='ready'?holdings.positions.map(p=><div key={p.symbol} className="flex justify-between gap-3 py-2 tabular-nums">
              <span>{p.quantity} {p.symbol}</span><span className="text-right">{price(p.usd)}
                {p.lastTradeAt!==null&&<span className="block">As of {new Date(p.lastTradeAt).toLocaleString()}</span>}
                {p.pnl&&<span className={'block '+stockChangeTone(p.pnl.percent)}>Unrealized {price(p.pnl.usd)} ({stockChangePercent(p.pnl.percent)})</span>}
              </span></div>):<>Holdings unavailable. {again}</>}
        </div>
      </section>
      <p className={caption}>Prices reflect token trades on Base. Trading in Pocket is unavailable for these tokens.</p>
      {detail&&<PocketBottomSheet title={names[detail.symbol]} swipeToClose showCloseButton={false} onClose={()=>select(undefined)}>
        <h2 className="text-center text-base font-semibold">{names[detail.symbol]} ({detail.symbol})</h2>
        <p className="my-5 text-center text-3xl font-semibold tabular-nums">{price(detail.usd)}</p>
        <dl className="space-y-4 text-sm">
          {([['24h change',detail.change===null?'Unavailable':stockChangePercent(detail.change)],['24h volume',price(detail.volume)],['Last trade',detail.lastTradeAt?new Date(detail.lastTradeAt).toLocaleString():'Unavailable'],['Network','Base']] as const).map(([k,v])=><div key={k} className="flex justify-between gap-3"><dt className={caption}>{k}</dt><dd className="text-right tabular-nums">{v}</dd></div>)}
        </dl>
        <button type="button" className="pocket-cta-primary mb-3 mt-5 w-full" onClick={()=>select(undefined)}>Done</button>
      </PocketBottomSheet>}
    </main>
  </PocketRouteShell>
}
