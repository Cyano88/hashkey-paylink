import PocketStockTicker from '../components/PocketStockTicker'
import useStockVolumes from '../hooks/useStockVolumes'
import PocketCheckoutFundingBridge from '../components/PocketCheckoutFundingBridge'
import {PortfolioBag} from '../components/PocketIcons'
import {PocketPortfolioActivity} from '../components/PocketStockActivity'
import {persistPocketCurrency} from '../lib/pocketDisplayCurrency'
import {stockChangeTone,stockChangePercent} from '../lib/pocketStockChange'
import { formatPocketFiatAmount } from '../lib/pocketDisplayCurrency'
import {usePocketStockBasisState} from '../hooks/usePocketStockBasis'
import {stockUnrealizedPnl} from '../lib/pocketStockPnl'
import PocketStockPnl from '../components/PocketStockPnl'
import PocketDisplayCurrencyPicker from '../components/PocketDisplayCurrencyPicker'
import usePocketLastKnownValue from '../hooks/usePocketLastKnownValue'
import PocketBalanceRefresh from '../components/PocketBalanceRefresh'
import {pocketStockBalanceValue} from '../lib/pocketStockBalanceValue'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
import PocketBottomSheet from '../components/PocketBottomSheet'
import PocketStockDetail from '../components/PocketStockDetail'
import {prefetchStockHistory} from '../hooks/usePocketStockHistory'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate, useNavigate, useSearchParams, useLocation, useNavigationType } from 'react-router-dom'
import { ChevronRight, Search } from '../components/PocketIcons'
import { PocketSkeletonBar } from '../components/PocketContentSkeletons'
import PocketRecentActivitySkeleton from '../components/PocketRecentActivitySkeleton'
import PocketStockActivity from '../components/PocketStockActivity'
import PocketStockTransferMenu from '../components/PocketStockTransferMenu'
import PocketXPay from '../components/PocketXPay'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'
import PocketStockTrade from '../components/PocketStockTrade'
import PocketStockWalletActions from '../components/PocketStockWalletActions'
import usePocketStockWallet from '../hooks/usePocketStockWallet'
import { stockQuantity, stockAssets } from '../lib/pocketXStocksWallet'
import PocketStockNotifications from '../components/PocketStockNotifications'
import PocketFlowHeader from '../components/PocketFlowHeader'
import usePocketProfile from '../hooks/usePocketProfile'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import PocketRouteShell from '../components/PocketRouteShell'
import type { PocketNavTab } from '../components/PocketBottomNav'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketStockQuotes, { type StockQuote } from '../hooks/usePocketStockQuotes'
import {formatPocketDisplayAmount} from '../lib/pocketMoney'
import ranking from '../lib/pocketXStocksRanking.json'
import catalogue from '../lib/pocketXStocksCatalog.json'
import { xStockNavPath, xStockPath, type XStockView } from '../lib/pocketRail'

type Asset = Pick<typeof catalogue.assets[number], 'symbol' | 'name' | 'address' | 'icon'>
const featuredSymbols = ['NVDAx', 'AAPLx', 'TSLAx', 'MSFTx', 'GOOGLx', 'AMZNx', 'METAx', 'SPYx']
const featured = featuredSymbols.flatMap(symbol => catalogue.assets.filter(asset => asset.symbol === symbol))
const dollars = (value: number) => formatPocketFiatAmount(value, 'USD')

function AssetRow({ asset, quote, busy, quantity, quantityLoading, pnl, pnlLoading, onOpen, formatValue = dollars, usdcRate }: { pnlLoading?:boolean; pnl?: ReturnType<typeof stockUnrealizedPnl>; usdcRate?: number; formatValue?: (value: number) => ReactNode; quantity?: string | null; quantityLoading?: boolean; asset: Asset; quote?: StockQuote; busy: boolean; onOpen: () => void }) {
  const [imageFailed, setImageFailed] = useState(false)
  return <button type="button" onPointerDown={()=>prefetchStockHistory(asset.address)} onFocus={()=>prefetchStockHistory(asset.address)} onClick={onOpen} className="flex min-h-[72px] w-full items-center gap-3 px-1 py-3 text-left text-gray-950 transition dark:text-white hover:bg-gray-50 dark:hover:bg-white/[0.04]">
    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-[10px] font-black dark:bg-white/10">{!imageFailed ? <img src={asset.icon} onError={() => setImageFailed(true)} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-contain" /> : asset.symbol.slice(0, 3)}</span>
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{asset.name}</span><span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{asset.symbol}</span>{quantity != null && <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{formatPocketDisplayAmount(quantity)} shares</span>}</span>
    <span className="max-w-[55%] shrink-0 text-right"><span className="block text-sm font-semibold tabular-nums">{quantity !== undefined ? quantityLoading ? <PocketAmountShimmer/> : quantity == null ? 'Unavailable' : Number(quantity)===0 ? formatValue(0) : quote ? formatValue(Number(quantity)*quote.usd) : busy ? <PocketAmountShimmer/> : 'Unavailable' : quote ? formatValue(quote.usd) : busy ? <PocketAmountShimmer/> : 'Unavailable'}</span>{quantity != null && <span className="block min-h-5"><PocketStockPnl compact value={pnl||null} loading={pnlLoading}/></span>}{quantity === undefined && quote?.change != null && <span className={'mt-1 block text-xs tabular-nums '+stockChangeTone(quote.change)}>{stockChangePercent(quote.change)} <span className="text-gray-500 dark:text-gray-400">24h</span></span>}</span>
    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-gray-400" />
  </button>
}

export default function PocketXStocksPage({ view }: { view: Exclude<XStockView, 'account' | 'verify-name'> }) {
  const [stockActions,setStockActions]=useState<HTMLSpanElement|null>(null)
  const [activityTab,setActivityTab]=useState(false)
  const [currencyOpen, setCurrencyOpen] = useState(false)
  const [xpayFixed,setXpayFixed]=useState(false)
  const [tradeBusy,setTradeBusy]=useState(false)
  const navigate = useNavigate()
  const location = useLocation(), navigationType = useNavigationType()
  const wallet = usePocketStockWallet()
  const [params, setParams] = useSearchParams()
  const identity = usePocketIdentity()
  const {email}=identity
  const profile=usePocketProfile(identity)
  const currency=usePocketDisplayCurrency()
  const fx = usePocketFxQuote(1, currency !== 'USDC', currency === 'UGX' ? 'UGX' : 'NGN')
  const freshFx = fx.quote && !fx.quote.stale && fx.quote.expiresAt > Date.now() ? fx.quote.rate : null
  const formatValue = (value: number) => currency !== 'USDC' ? freshFx ? formatPocketFiatAmount(value * freshFx, currency) : fx.loading ? <PocketSkeletonBar className="inline-block h-3 w-16" /> : '—' : dollars(value)
  const snapshot = wallet.displaySnapshot || wallet.snapshot
  const held = (snapshot?.holdings || []).filter(h => h.units > 0n && stockAssets.some(asset=>asset.address.toLowerCase()===h.asset.address.toLowerCase()))
  const [query,setQuery] = useState(()=>{try{return sessionStorage.getItem('pocket:stocks:search')||''}catch{return ''}})
  const [detailOrder,setDetailOrder] = useState<'buy'|'sell'|null>(null)
  useEffect(()=>{setDetailOrder(null)},[view,params.get('asset')])
  const selected = catalogue.assets.find(a => a.symbol === params.get('asset'))
  const filtered = useMemo(() => catalogue.assets.filter(a => (a.name + ' ' + a.symbol + ' ' + a.address).toLowerCase().includes(query.trim().toLowerCase())), [query])
  const list = view === 'home' || view === 'trade' ? featured : query.trim() ? filtered : ranking.symbols.flatMap(symbol => catalogue.assets.filter(a => a.symbol === symbol))
  const quoteAssets = [...(snapshot?.holdings.map(h => h.asset) || []), ...(['home','market','trade'].includes(view) ? list : []), ...(selected ? [selected] : [])]
  const quotes = usePocketStockQuotes([...new Set(quoteAssets.map(a => a.address))])
  const displayQuotes = quotes.displayQuotes
  const displayStale = wallet.balanceStale || quotes.stale
  const lastObserved = Math.min(snapshot?.observedAt || Date.now(), ...Object.values(quotes.displayQuotes).map(q => q.fetchedAt))
  const showLastUpdated = displayStale && Date.now() - lastObserved >= 120_000
  const lastUpdated = 'Last updated ' + new Date(lastObserved).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
  const balanceValues=pocketStockBalanceValue(snapshot,displayQuotes)
  const lastInvestment=usePocketLastKnownValue(email+':'+wallet.address+':USD',balanceValues.investments)
  const {basis,loading:basisLoading}=usePocketStockBasisState(wallet.address,view==='portfolio'||!!selected)
  const pnl=stockUnrealizedPnl(snapshot,basis,displayQuotes)
  const active: PocketNavTab = 'services'
  const openAsset = (asset: Asset) => navigate(xStockPath('detail')+'?asset='+encodeURIComponent(asset.symbol), {state:{stockDetailFrom:location.pathname+location.search}})
  const closeAsset = () => location.state?.stockDetailFrom ? navigate(-1) : navigate(xStockPath('home'),{replace:true})
  const owned = selected ? snapshot?.holdings.find(h => h.asset.address.toLowerCase() === selected.address.toLowerCase()) : undefined
  const holdingsLoading = (!wallet.ready || !snapshot) && !wallet.error && !wallet.balanceError
  const pnlLoadingFor=(address?:string)=>held.some(h=>(!address||h.asset.address.toLowerCase()===address.toLowerCase())&&(basisLoading||(!displayQuotes[h.asset.address.toLowerCase()]&&quotes.busy)))
  const investmentLoading = holdingsLoading || (balanceValues.investments === null && quotes.busy)
  const openTrade = (mode:'buy'|'sell') => setDetailOrder(mode)
  const closeTrade = () => setDetailOrder(null)
  const isAction = ['send', 'receive', 'request'].includes(view)
  const actionLabel = view === 'send' ? 'Send stocks' : view === 'receive' ? 'Receive stocks' : 'Request stocks'

  const {rows,loading}=useStockVolumes(view==='home'||view==='trade')
  const trending=rows.flatMap(row=>{
    const asset=featured.find(a=>a.symbol===row.symbol)
    const q=asset&&displayQuotes[asset.address.toLowerCase()]
    return asset&&q&&Date.now()-q.fetchedAt<300000&&q.change!=null&&Number.isFinite(q.change)?[{asset,price:dollars(q.usd),change:q.change,fetchedAt:q.fetchedAt}]:[]
  })
  const market = <section>
    {view !== 'market' && <div className="flex items-center justify-between"><h2 className="text-base font-semibold">Explore stocks</h2><button type="button" onClick={() => navigate(xStockPath('market'))} className="flex min-h-11 items-center gap-1 text-xs font-medium text-gray-500 dark:text-gray-400">View all<ChevronRight className="h-3.5 w-3.5" /></button></div>}
    {view === 'market' && <label className="flex items-center gap-2 rounded-xl bg-gray-100 px-3 dark:bg-white/[0.06]"><Search className="h-4 w-4 text-gray-400" /><input aria-label="Search stocks" value={query} onChange={e => {setQuery(e.target.value);try{sessionStorage.setItem('pocket:stocks:search',e.target.value)}catch{}}} placeholder="Search companies or symbols" className="min-h-12 min-w-0 flex-1 bg-transparent text-sm outline-none" /></label>}
    <div className="mt-2 divide-y divide-gray-100 dark:divide-[#262626]">{list.map(asset => <AssetRow formatValue={dollars} key={asset.symbol} asset={asset} quote={displayQuotes[asset.address.toLowerCase()]} busy={quotes.busy} onOpen={() => openAsset(asset)} />)}</div>
    {!list.length && <p role="status" className="py-10 text-center text-xs text-gray-400">No stocks match your search.</p>}
  </section>
  const holdings = <section>
    {view!=='portfolio'&&<div className="flex items-center justify-between"><h2 className="text-base font-semibold">Your holdings</h2>{held.length > 3 && <button type="button" onClick={()=>navigate(xStockPath('portfolio'))} className="flex min-h-11 items-center gap-1 text-xs text-gray-500 dark:text-gray-400">View all<ChevronRight className="h-3.5 w-3.5"/></button>}</div>}
    {holdingsLoading ? <div className="py-4"><PocketRecentActivitySkeleton /></div> : !snapshot?.complete ? <p role="status" className="py-5 text-sm text-gray-500 dark:text-gray-400">Holdings unavailable. Pull down to refresh.</p> : held.length ? <div className="mt-2 divide-y divide-gray-100 dark:divide-[#262626]">{(view==='portfolio'?held:held.slice(0,3)).map(h=><AssetRow key={h.asset.address} asset={h.asset} pnlLoading={pnlLoadingFor(h.asset.address)} pnl={stockUnrealizedPnl(snapshot,basis,displayQuotes,h.asset.address)} quantity={stockQuantity(h.units,h.decimals)} quote={displayQuotes[h.asset.address.toLowerCase()]} busy={quotes.busy} onOpen={()=>openAsset(h.asset)}/>)}</div> : <p className="py-5 text-sm text-gray-500 dark:text-gray-400">Your investments will appear here. Explore a stock to get started.</p>}
  </section>
  const portfolio = <>
    <PocketFlowHeader title="Portfolio" centered wideActions rightAction={<span ref={setStockActions} className="flex items-center"/>} onBack={()=>navigate(xStockPath("home"),{replace:true})} />
    <section className="pt-4 text-center" aria-label="Stock cash balance">
      <p className="text-sm font-medium text-gray-500 dark:text-gray-400">Stock cash balance</p>
      <div className="mt-2 flex min-h-12 items-center justify-center gap-2 font-semibold tracking-tight tabular-nums">
        {snapshot?.cash!=null?<span className="inline-flex max-w-full items-center gap-[0.2em] text-[clamp(1.5rem,9vw,2.5rem)]">
          <img src="/brand/usdc-circle-logo.png" alt="USDC" className="h-[0.88em] w-[0.88em] shrink-0 rounded-full object-contain grayscale contrast-200 dark:invert"/>
          <span className="min-w-0 break-all">{formatPocketDisplayAmount(stockQuantity(snapshot.cash,6))}</span>
        </span>:holdingsLoading?<PocketAmountShimmer label="Loading stock cash balance"/>:<span className="text-sm">Unavailable</span>}
      </div>
      <PocketCheckoutFundingBridge stocks network="xlayer" asset="USDC" onReturn={()=>wallet.refresh()}/>
    </section>
    <section aria-label="Stock investments" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-gray-100 px-4 py-4 dark:bg-white/[0.06]">
      <div className="min-w-0">
      <p className="text-xs text-gray-500 dark:text-gray-400">Investment value</p>
      <p className="mt-1 text-xl font-semibold tabular-nums tracking-tight">{balanceValues.investments !== null ? dollars(balanceValues.investments) : lastInvestment!==null?dollars(lastInvestment):<PocketBalanceRefresh loading={investmentLoading||wallet.balanceBusy} failed={!!(wallet.balanceError||quotes.error)}/>}</p>
      {currency !== 'USDC' && <button type="button" aria-label="Change investment display currency" onClick={()=>setCurrencyOpen(true)} className="mt-1 inline-flex min-h-8 items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">{balanceValues.investments !== null ? formatValue(balanceValues.investments) : investmentLoading ? <PocketAmountShimmer label="Updating local investment value"/> : currency}<ChevronRight className="h-3.5 w-3.5"/></button>}
      </div>
      <div className="min-h-6"><PocketStockPnl value={pnl} loading={pnlLoadingFor()}/></div>
    </section>
    <div className="flex gap-2" aria-label="Portfolio views">{['Holdings','Activity'].map((label,i)=><button type="button" key={label} aria-pressed={activityTab===Boolean(i)} onClick={()=>setActivityTab(Boolean(i))} className={'min-h-11 rounded-full px-4 text-sm font-semibold '+(activityTab===Boolean(i)?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'bg-gray-100 dark:bg-neutral-900')}>{label}</button>)}</div>
    {!activityTab&&holdings}
    <div hidden={!activityTab}>
      <PocketPortfolioActivity key={email} address={wallet.address||''} active={activityTab} actions={stockActions} showActivity={()=>setActivityTab(true)}/>
    </div>
  </>
  const overview = <>
    <PocketFlowHeader title="Stocks" centered onBack={()=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.services)} rightAction={<button type="button" aria-label="Stock portfolio" onClick={()=>navigate(xStockPath('portfolio'))} className="ml-auto flex min-h-11 min-w-11 items-center justify-end text-gray-600 dark:text-gray-300"><PortfolioBag className="h-5 w-5"/></button>}/>
    <button type="button" onClick={()=>{setQuery('');try{sessionStorage.removeItem('pocket:stocks:search')}catch{}navigate(xStockPath('market'))}} className="flex min-h-12 w-full items-center gap-2 rounded-xl bg-gray-100 px-3 text-sm text-gray-500 dark:bg-white/[0.06] dark:text-gray-400"><Search className="h-4 w-4"/>Search companies or symbols</button>
    <button type="button" onClick={()=>navigate(xStockPath('home')+'?network=base')} className="flex min-h-12 w-full items-center gap-3 text-left text-[15px] font-medium">
      <img alt="" src="/brand/base-logo.jpeg" className="h-6 w-6 rounded-full"/>
      <span className="flex-1">Stocks on Base</span><ChevronRight className="h-4 w-4"/>
    </button>
    <PocketStockTicker items={trending} loading={loading||quotes.busy} onOpen={openAsset}/>
    {market}
  </>
  if(view==='detail') {
    if(!selected)return <Navigate to={xStockPath('home')} replace/>
    const quote=displayQuotes[selected.address.toLowerCase()]
    const quantity=owned?formatPocketDisplayAmount(stockQuantity(owned.units,owned.decimals)):snapshot?.complete?'0':holdingsLoading?<PocketAmountShimmer label="Loading shares"/>:<span className="text-gray-500 dark:text-gray-400">Unavailable</span>
    const value=owned?(quote?dollars(Number(stockQuantity(owned.units,owned.decimals))*quote.usd):quotes.busy?<PocketAmountShimmer label="Loading investment value"/>:<span className="text-gray-500 dark:text-gray-400">Unavailable</span>):snapshot?.complete?dollars(0):holdingsLoading?<PocketAmountShimmer label="Loading investment value"/>:<span className="text-gray-500 dark:text-gray-400">Unavailable</span>
    return <PocketRouteShell active={active} restoreScroll={false} onSelect={tab=>navigate(xStockNavPath(tab))}>
      <PocketStockDetail key={selected.address} asset={selected} quote={quote} priceLoading={quotes.busy} pnlLoading={pnlLoadingFor(selected.address)} quantity={quantity} value={value} canSell={!!owned&&owned.units>0n} pnl={stockUnrealizedPnl(snapshot,basis,displayQuotes,selected.address)} showLocalValue={currency!=='USDC'} localValue={currency!=='USDC'&&freshFx?formatValue:undefined} onBack={closeAsset} onTrade={openTrade}/>
      {detailOrder&&<>
        <PocketStockTrade key={selected.symbol+detailOrder} investment wallet={wallet} initialAsset={selected.symbol} initialMode={detailOrder==='sell'?'sell':'buy'} onBusyChange={setTradeBusy} onDone={closeTrade}/>
      </>}
    </PocketRouteShell>
  }
  if(selected)return <Navigate to={xStockPath('detail')+'?asset='+encodeURIComponent(selected.symbol)} replace/>
  if(view==='xpay'&&!params.get('merchant'))return <Navigate to={POCKET_BASE_PATH+'/xpay'} replace state={{xpayOrigin:'xstocks'}}/>
  return <PocketRouteShell restoreScroll={(view!=='home'&&view!=='trade')||navigationType==='POP'} fixedPage={view==='xpay'&&xpayFixed} active={active} onSelect={tab => navigate(xStockNavPath(tab))}>
    <div className={view==='xpay'&&xpayFixed?"pocket-stock-page flex min-h-0 flex-1 flex-col text-gray-950 dark:text-white":"pocket-stock-page space-y-5 text-gray-950 dark:text-white"}>
      {view === 'home' || view === 'trade' ? overview : view === 'xpay' ? <PocketXPay wallet={wallet} onLayoutChange={setXpayFixed} /> : view === 'swap' ? <><PocketFlowHeader title="Swap" onBack={()=>navigate(xStockPath('home'))}/><PocketStockTrade wallet={wallet} initialMode="swap" /></> : view === 'market' ? <><PocketFlowHeader title="Explore stocks" centered onBack={()=>navigate(xStockPath('home'))}/>{market}</> : view === 'portfolio' ? portfolio : view === 'notifications' ? <><PocketFlowHeader title="Notifications" onBack={() => navigate(xStockPath('home'))} /><PocketStockNotifications /></> : view === 'activity' ? <PocketStockActivity wallet={wallet}/> : isAction ? ((view==='send'||view==='receive')&&!params.has('mode')&&!params.has('recipient') ? <PocketStockTransferMenu kind={view}/> : <><PocketFlowHeader title={actionLabel} onBack={()=>navigate(xStockPath(view==='request'?'receive':view as 'send'|'receive'))}/>{view==='send'&&params.get('mode')==='pocket'?<p className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">Free Pocket ID transfers are not available yet.</p>:<PocketStockWalletActions key={view+params.toString()} wallet={wallet} view={view as 'send' | 'receive' | 'request'}/>} {view==='request'&&<PocketStockNotifications history/>}</>) : null}
    </div>
    {view==='trade' && <>
      <PocketStockTrade key={params.toString()} investment wallet={wallet} initialAsset={params.get('buy')||params.get('sell')||undefined} initialMode={params.has('sell')?'sell':'buy'} onBusyChange={setTradeBusy} onDone={()=>navigate(xStockPath('home'))}/>
    </>}
    {currencyOpen && <PocketDisplayCurrencyPicker current={currency} busy={profile.busy} error={profile.error} onBack={()=>setCurrencyOpen(false)} onSelect={next=>persistPocketCurrency(email,next,profile.saveDisplayCurrency)} />}
  </PocketRouteShell>
}
