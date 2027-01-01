import {useLocation,useSearchParams} from 'react-router-dom'
import {type ReactNode} from 'react'
import {PortfolioBag,Search} from '../components/PocketIcons'
import PocketStockTicker from '../components/PocketStockTicker'
import PocketStockDetail from '../components/PocketStockDetail'
import PocketStockPnl from '../components/PocketStockPnl'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
import {prefetchStockHistory} from '../hooks/usePocketStockHistory'
import {type StockQuote} from '../hooks/usePocketStockQuotes'
import {formatPocketDisplayAmount} from '../lib/pocketMoney'
import {formatPocketFiatAmount} from '../lib/pocketDisplayCurrency'
import logos from '../lib/pocketXStocksCatalog.json'
import {featuredBaseSymbols} from '../lib/pocketBaseShares'
import catalogue from '../lib/pocketBaseStocks.json'
import type {stockUnrealizedPnl} from '../lib/pocketStockPnl'
import {useEffect,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import {ChevronRight} from '../components/PocketIcons'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {POCKET_BASE_PATH,POCKET_ROUTES} from '../lib/pocketRoutes'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {stockChangePercent,stockChangeTone} from '../lib/pocketStockChange'

const names=Object.fromEntries(catalogue.map(a=>[a.symbol,a.name]))
type SymbolKey=string
type Market={priceStatus?:string;updatedAt?:number;symbol:SymbolKey;usd:number|null;change:number|null;volume:number|null;lastTradeAt:number|null}
type Position={symbol:SymbolKey;quantity:string;shares?:string|null;usd:number|null;lastTradeAt:number|null;pnl:{usd:number;percent:number}|null}
type Holdings={state:'ready';positions:Position[];valueUsd:number|null;pnl:Position['pnl']}|{state:'empty'|'unlinked'|'error'}

type Asset={address:string;name:string;symbol:string;icon:string}
const assets:Asset[]=catalogue.map(a=>{
  const old=logos.assets.find(x=>x.symbol===a.symbol.slice(0,-1)+'x')
  return old?{...a,name:old.name}:a
})
const featured=featuredBaseSymbols.flatMap(symbol=>assets.filter(a=>a.symbol===symbol))
for(const asset of assets)if(featured.length<8&&!featured.includes(asset))featured.push(asset)
const dollars=(n:number)=>formatPocketFiatAmount(n,'USD')
function AssetRow({ noPrice, asset, quote, busy, quantity, shares, quantityLoading, pnl, pnlLoading, onOpen, formatValue = dollars, usdcRate }: { noPrice?:boolean; pnlLoading?:boolean; pnl?: ReturnType<typeof stockUnrealizedPnl>; usdcRate?: number; formatValue?: (value: number) => ReactNode; quantity?: string | null;shares?:string|null; quantityLoading?: boolean; asset: Asset; quote?: StockQuote; busy: boolean; onOpen: () => void }) {
  const [imageFailed, setImageFailed] = useState(false)
  return <button type="button" onPointerDown={()=>prefetchStockHistory(asset.address)} onFocus={()=>prefetchStockHistory(asset.address)} onClick={onOpen} className="flex min-h-[72px] w-full items-center gap-3 px-1 py-3 text-left text-gray-950 transition dark:text-white hover:bg-gray-50 dark:hover:bg-white/[0.04]">
    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-[10px] font-black dark:bg-white/10">{!imageFailed ? <img src={asset.icon} onError={() => setImageFailed(true)} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-contain" /> : asset.symbol.slice(0, 3)}</span>
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{asset.name}</span><span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{asset.symbol}</span>{quantity != null && <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{formatPocketDisplayAmount(shares??quantity)} {shares==null?'tokens':'shares'}</span>}</span>
    <span className="max-w-[55%] shrink-0 text-right"><span className="block text-sm font-semibold tabular-nums">{quantity !== undefined ? quantityLoading ? <PocketAmountShimmer/> : quantity == null ? 'Unavailable' : Number(quantity)===0 ? formatValue(0) : quote ? formatValue(Number(quantity)*quote.usd) : busy ? <PocketAmountShimmer/> : 'Unavailable' : quote ? formatValue(quote.usd) : busy ? <PocketAmountShimmer/> : noPrice ? 'No recent price' : 'Unavailable'}</span>{quantity != null && <span className="block min-h-5"><PocketStockPnl compact value={pnl||null} loading={pnlLoading}/></span>}{quantity === undefined && quote?.change != null && <span className={'mt-1 block text-xs tabular-nums '+stockChangeTone(quote.change)}>{stockChangePercent(quote.change)} <span className="text-gray-500 dark:text-gray-400">24h</span></span>}</span>
    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-400" />
  </button>
}

const caption='text-[13px] font-medium leading-[18px] text-[#595959] dark:text-[#a3a3a3]'
const endpoint=(name:string)=>pocketApiUrl('/api/pocket/stocks/base/'+name)

export default function PocketBaseStocksPage(_props:{view?:string}){
  const navigate=useNavigate()
  const {user,authenticated,getAccessToken}=usePocketIdentity()
  const owner=authenticated?user?.id:undefined
  const [quotes,setQuotes]=useState<Market[]>()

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
        const response=await fetch(endpoint('markets?catalog=full'),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(9500)])})
        if(!response.ok)throw Error()
        const body=await response.json()
        const items:Market[]=Array.isArray(body.items)?body.items.filter((q:Market)=>q&&Object.hasOwn(names,q.symbol)):[]
        if(!items.length||new Set(items.map(q=>q.symbol)).size!==items.length||items.some(q=>q.usd!==null&&(!Number.isFinite(q.usd)||q.usd<=0)))throw Error()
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
    if(!owner||!['detail','portfolio'].includes(_props.view||''))return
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
  },[owner,getAccessToken,retry,_props.view])


  const [params]=useSearchParams()
  const location=useLocation()
  const view=_props.view||'home'
  const xStockPath=(v:string)=>POCKET_BASE_PATH+'/xstocks/'+v
  const [query,setQuery]=useState(()=>{try{return sessionStorage.getItem('pocket:stocks:search')||''}catch{return ''}})
  const list=view!=='market'?featured:!query.trim()?assets:assets.filter(a=>(a.name+' '+names[a.symbol]+' '+a.symbol+' '+a.address).toLowerCase().includes(query.trim().toLowerCase()))
  const selected=assets.find(a=>a.symbol===params.get('asset'))
  const openAsset=(asset:Asset)=>navigate(xStockPath('detail')+'?asset='+encodeURIComponent(asset.symbol),{state:{stockDetailFrom:location.pathname+location.search}})
  const closeAsset=()=>location.state?.stockDetailFrom?navigate(-1):navigate(xStockPath('home'),{replace:true})
  const busy=!quotes&&!failed
  const noPrice=new Set((quotes||[]).filter(q=>q.priceStatus==='no_recent_trade').map(q=>q.symbol))
  const displayQuotes:Record<string,StockQuote>={}
  const ranked=(quotes||[]).slice().sort((a,b)=>(b.volume??0)-(a.volume??0)).flatMap(q=>{
    const asset=assets.find(a=>a.symbol===q.symbol)
    const at=q.lastTradeAt??q.updatedAt
    if(!asset||q.usd==null||!at||Date.now()-at>=86400000)return []
    displayQuotes[asset.address]={usd:q.usd,change:q.change,volume:q.volume??0,fetchedAt:at}
    return failed||q.priceStatus==='unavailable'||!q.lastTradeAt||q.change==null||Date.now()-q.lastTradeAt>300000?[]:[{asset,price:dollars(q.usd),change:q.change,fetchedAt:at}]
  })
  const trending=ranked.slice(0,12)
  const loading=busy
  const portfolioHeader=<PocketFlowHeader title="Portfolio" centered wideActions onBack={()=>navigate(xStockPath('home'),{replace:true})}/>
  const empty=holdings?.state==='empty'
  const available=holdings?.state==='ready'
  const value=available?holdings.valueUsd:empty?0:null
  const pending=!holdings&&!!owner
  const position=available?holdings.positions.find(p=>p.symbol===selected?.symbol):undefined
  const retryButton=<button className="min-h-11 text-sm font-medium underline" onClick={()=>{setFailed(false);refresh(n=>n+1)}}>Retry</button>
  const portfolioView=<>
    <section aria-label="Stock investments" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-gray-100 px-4 py-4 dark:bg-white/[0.06]">
      <div className="min-w-0">
        <p className="text-xs text-gray-500 dark:text-gray-400">Investment value</p>
        <p className="mt-1 text-xl font-semibold tabular-nums tracking-tight">{value!=null?dollars(value):pending?<PocketAmountShimmer/>:'Unavailable'}</p>
      </div>
      <div className="min-h-6"><PocketStockPnl value={available?holdings.pnl:null} loading={pending}/></div>
    </section>
    <section>
      <h2 className="text-base font-semibold">Holdings</h2>
      {pending?<PocketAmountShimmer/>:empty?<p className="py-5 text-sm text-gray-500 dark:text-gray-400">Your investments will appear here. Explore a stock to get started.</p>:
        available?<div className="mt-2 divide-y divide-gray-100 dark:divide-[#262626]">{holdings.positions.map(p=>{
          const asset=assets.find(a=>a.symbol===p.symbol)
          return asset&&<AssetRow key={p.symbol} asset={asset} quantity={p.quantity} shares={p.shares} pnl={p.pnl} quote={displayQuotes[asset.address]} busy={busy} onOpen={()=>openAsset(asset)}/>
        })}</div>:<p>Holdings unavailable. {retryButton}</p>}
    </section>
  </>
  const market = <section>
    {view !== 'market' && <div className="flex items-center justify-between"><h2 className="text-base font-semibold">Explore stocks</h2><button type="button" onClick={() => navigate(xStockPath('market'))} className="flex min-h-11 items-center gap-1 text-xs font-medium text-gray-500 dark:text-gray-400">View all<ChevronRight className="h-3.5 w-3.5" /></button></div>}
    {view === 'market' && <label className="flex items-center gap-2 rounded-xl bg-gray-100 px-3 dark:bg-white/[0.06]"><Search className="h-4 w-4 text-gray-400" /><input aria-label="Search stocks" value={query} onChange={e => {setQuery(e.target.value);try{sessionStorage.setItem('pocket:stocks:search',e.target.value)}catch{}}} placeholder="Search companies or symbols" className="min-h-12 min-w-0 flex-1 bg-transparent text-sm outline-none" /></label>}
    <div className="mt-2 divide-y divide-gray-100 dark:divide-[#262626]">{list.map(asset => <AssetRow noPrice={!failed&&noPrice.has(asset.symbol)} formatValue={dollars} key={asset.symbol} asset={asset} quote={displayQuotes[asset.address.toLowerCase()]} busy={busy} onOpen={() => openAsset(asset)} />)}</div>
    {!list.length && <p role="status" className="py-10 text-center text-xs text-gray-400">No stocks match your search.</p>}
  </section>
  const overview = <>
    <PocketFlowHeader title="Stocks" centered onBack={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.services)} rightAction={<button type="button" aria-label="Stock portfolio" onClick={()=>navigate(xStockPath('portfolio'))} className="ml-auto flex min-h-11 min-w-11 items-center justify-end text-gray-600 dark:text-gray-300"><PortfolioBag className="h-5 w-5"/></button>}/>
    <button type="button" onClick={()=>{setQuery('');try{sessionStorage.removeItem('pocket:stocks:search')}catch{}navigate(xStockPath('market'))}} className="flex min-h-12 w-full items-center gap-2 rounded-xl bg-gray-100 px-3 text-sm text-gray-500 dark:bg-white/[0.06] dark:text-gray-400"><Search className="h-4 w-4"/>Search companies or symbols</button>
    <PocketStockTicker items={trending} loading={loading||busy} onOpen={openAsset}/>
    {market}
  </>

  const detail=view==='detail'&&selected
  return <PocketRouteShell fixedHeader={view==='portfolio'?portfolioHeader:undefined} active="services" restoreScroll={!detail} onSelect={tab=>navigate(POCKET_BASE_PATH+(tab==='profile'?POCKET_ROUTES.profile:tab==='services'?POCKET_ROUTES.services:POCKET_ROUTES.home))}>
    {detail?<PocketStockDetail key={detail.address} asset={detail} quote={displayQuotes[detail.address]} priceLoading={busy}
      quantity={position?position.shares==null?'Unavailable':formatPocketDisplayAmount(position.shares):empty||available?'0':pending?<PocketAmountShimmer/>:'Unavailable'}
      value={position?position.usd==null?'Unavailable':dollars(position.usd):empty||available?dollars(0):pending?<PocketAmountShimmer/>:'Unavailable'}
      pnl={position?.pnl??null} canSell={!!position} onBack={closeAsset}/>:
      <div className="pocket-stock-page space-y-5 text-gray-950 dark:text-white">
        {view==='portfolio'?portfolioView:view==='market'?<><PocketFlowHeader title="Explore stocks" centered onBack={()=>navigate(xStockPath('home'))}/>{market}</>:overview}
        {failed&&view!=='portfolio'&&<p role="status" className={caption}>Prices delayed. {retryButton}</p>}
      </div>}
  </PocketRouteShell>
}
