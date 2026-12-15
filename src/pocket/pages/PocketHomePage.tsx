import {MoneyText,MoneyAmount} from '../../components/MoneyText'
import usePocketHomeDisplayBalance from '../hooks/usePocketHomeDisplayBalance'
import PocketBalanceRefresh from '../components/PocketBalanceRefresh'
import usePocketEurcBalances from '../hooks/usePocketEurcBalances'
import usePocketBscBalances from '../hooks/usePocketBscBalances'
import {pocketCashBalance,pocketCashEnabled} from '../lib/pocketCashBalance'
import usePocketNativeBalances from '../hooks/usePocketNativeBalances'
import {pocketNativeOnNetwork} from '../lib/pocketNativeAssets'
import usePocketCeloPortfolio from '../hooks/usePocketCeloPortfolio'
import usePocketPortfolio from '../hooks/usePocketPortfolio'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
import PocketHeaderIdentity from '../components/PocketHeaderIdentity'
import PocketNotificationButton from '../components/PocketNotificationButton'
import PocketActivityList from '../components/PocketActivityList'
import { persistPocketCurrency, legacyPocketCurrency, clearLegacyPocketCurrency, formatPocketFiatAmount } from '../lib/pocketDisplayCurrency'
import PocketDisplayCurrencyPicker from '../components/PocketDisplayCurrencyPicker'
import { POCKET_USDT_NETWORKS } from '../lib/pocketUsdtAssets'
import {pocketUsdtEnabled} from '../lib/pocketBaseUsdt'
import PocketAssetsSheet from '../components/PocketAssetsSheet'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import PocketLocalEquivalent from '../components/PocketLocalEquivalent'
import PocketHomeAction from '../components/PocketHomeAction'
import PocketBitcoinMonochromeIcon from '../components/PocketBitcoinMonochromeIcon'
import { currentPocketActivityRow } from '../lib/pocketActivityPresentation'
import PocketActivityReceipt from '../components/PocketActivityReceipt'
import type { PocketActivityRow } from '../models/pocketActivity'
import { isIncomingPosPayment, pocketBankRecipientLabel } from '../lib/pocketPurchaseKind'
import PocketWalletUpdateCard from '../components/PocketWalletUpdateCard'
import { pocketWalletPreparationNotice } from '../lib/pocketWalletPreparationNotice'
import { useState, useEffect, useRef, startTransition } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeftRight, ChevronRight, Eye, EyeOff, QrCode, Send, Receipt, Deposit } from '../components/PocketIcons'
import type { PocketNavTab } from '../components/PocketBottomNav'
import PocketRouteShell from '../components/PocketRouteShell'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWallets from '../hooks/usePocketWallets'
import usePocketActivity from '../hooks/usePocketActivity'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import usePocketProfile from '../hooks/usePocketProfile'
import { formatPocketDollarAmount } from '../lib/pocketMoney'
import { pocketPredictionTestMode, POCKET_BASE_PATH, POCKET_ROUTES, pocketPathFor } from '../lib/pocketRoutes'
import PocketRecentActivitySkeleton from '../components/PocketRecentActivitySkeleton'
import {refreshPocketData} from '../lib/pocketRefresh'

const BALANCE_VISIBLE_KEY = 'pocket.balanceVisible'
const NETWORKS = [
  { key: 'base', label: 'Base', logo: '/brand/base-logo.jpeg', dark: false },
  { key: 'arbitrum', label: 'Arbitrum', logo: '/brand/arbitrum-logo.jpeg', dark: false },
  { key: 'solana', label: 'Solana', logo: '/brand/solana-logo.jpeg', dark: true },
  { key: 'arc', label: 'Arc', logo: '/brand/arc-logo.jpeg', dark: true },
  { key: 'polygon', label: 'Polygon', logo: '/brand/polygon-logo.png', dark: false },
  { key: 'ethereum', label: 'Ethereum', logo: '/brand/ethereum-logo.png', dark: false },
] as const

function navPath(tab: PocketNavTab) {
  if (tab === 'profile') return POCKET_ROUTES.profile
  if (tab === 'bills') return pocketPathFor({ section: 'bills', view: 'overview' })
  if (tab === 'activity') return pocketPathFor({ section: 'activity', view: 'all' })
  return POCKET_ROUTES.home
}

export default function PocketHomePage() {
  const predictionTestMode=pocketPredictionTestMode()
  const bsc = usePocketBscBalances()
  const xlayer = usePocketPortfolio()
  const navigate = useNavigate()
  const opening=useRef(0)
  const [openingSwap,setOpeningSwap]=useState(false)
  useEffect(()=>()=>{opening.current++},[])
  const { authenticated, email, getAccessToken } = usePocketIdentity()
  const celo = usePocketCeloPortfolio(authenticated?email:'',xlayer.balanceScope)
  const wallets = usePocketWallets({ authenticated, email, getAccessToken })
  const eurc = usePocketEurcBalances({owner:authenticated?email:'',getAccessToken,wallets:wallets.wallets})
  const native = usePocketNativeBalances({owner:authenticated?email:'',getAccessToken,wallets:wallets.wallets})
  const currencyProfile=usePocketProfile({ authenticated, email, getAccessToken })
  const migration=useRef('')
  useEffect(()=>{
    const profile=currencyProfile.profile
    if(!authenticated||!email||!profile||profile.email.toLowerCase()!==email.toLowerCase()||currencyProfile.busy)return
    const local=legacyPocketCurrency(email)
    if(!local)return
    if(profile.displayCurrency===local){clearLegacyPocketCurrency(email);return}
    const key=email+':'+profile.updatedAt+':'+local
    if(migration.current===key)return
    migration.current=key
    void persistPocketCurrency(email,local,currencyProfile.saveDisplayCurrency)
  },[authenticated,email,currencyProfile.profile,currencyProfile.busy,currencyProfile.saveDisplayCurrency])
  const usdtRows = POCKET_USDT_NETWORKS.map(network => {
    const row = wallets.displayRows.find(item => item.key === network)
    return {network, balance: row?.usdt ?? 0, known: !authenticated || row?.usdt !== undefined, stale: row?.usdtStale ?? false}
  })
  const usdt = {rows: usdtRows, known: !pocketUsdtEnabled || usdtRows.every(row => row.known), balance: pocketUsdtEnabled ? usdtRows.reduce((sum, row) => sum + row.balance, 0) : 0}
  const activity = usePocketActivity({ authenticated, email, enabled: true, recent: true, getAccessToken })
  const currency = usePocketDisplayCurrency()
  const showNgn = currency !== 'USDC'
  const fx = usePocketFxQuote(1, showNgn, currency === 'UGX' ? 'UGX' : 'NGN', true)
  const [currencyOpen, setCurrencyOpen] = useState(false)
  const cash=pocketCashBalance(wallets.displayRows,authenticated,'display')
  const [assetsOpen, setAssetsOpen] = useState(false)
  const [selectedActivity, setSelectedActivity] = useState<PocketActivityRow | null>(null)
  const [balanceVisible, setBalanceVisible] = useState(() => window.localStorage.getItem(BALANCE_VISIBLE_KEY) !== 'false')
  const [balanceRefreshing,setBalanceRefreshing]=useState(false)
  const selectedActivityRow = currentPocketActivityRow(selectedActivity, activity.rows)
  const recent = activity.rows.filter(row => !isIncomingPosPayment(row)).slice(0, 4)
  const balancesVisible = authenticated && (wallets.displayComplete && usdt.known && xlayer.complete && native.complete && bsc.complete && celo.complete && eurc.complete)
  const displayTotal = wallets.displayTotal + usdt.balance + xlayer.total + native.total + bsc.total + eurc.total + celo.total
  const retained=usePocketHomeDisplayBalance(authenticated?email:'',{...Object.fromEntries(Object.entries(wallets.wallets).flatMap(([n,w])=>[[n,w?.address?.toLowerCase()],[n+':id',w?.walletId]])),xlayer:xlayer.balanceScope?.toLowerCase(),bsc:bsc.address?.toLowerCase()},{total:authenticated&&balancesVisible?displayTotal:null,cash:authenticated&&cash.known?cash.amount:null})
  const lastTotal=retained.total
  const shownCash=retained.cash
  const hidden = '****'
  const shownTotal=balancesVisible?displayTotal:lastTotal
  const balanceUnavailable=Boolean(wallets.error||xlayer.unavailable||bsc.unavailable||native.unavailable||celo.unavailable||eurc.unavailable)
  const balanceLoading=balanceRefreshing||wallets.balanceBusy||native.busy||eurc.busy||bsc.busy||xlayer.balanceBusy
  const retryBalances=()=>{if(balanceRefreshing)return;setBalanceRefreshing(true);void refreshPocketData().catch(()=>{}).finally(()=>setBalanceRefreshing(false))}
  const totalDisplay=!balanceVisible?hidden:shownTotal!==null?(currency==='USDC'?<MoneyAmount currency="USD" amount={formatPocketDollarAmount(shownTotal)}/>:fx.quote?<MoneyText>{formatPocketFiatAmount(shownTotal*fx.quote.rate,currency)}</MoneyText>:fx.loading?<PocketAmountShimmer label="Updating display currency"/>:'—'):balanceUnavailable?<PocketBalanceRefresh failed loading={balanceLoading} onRefresh={retryBalances}/>:<span role="status" aria-label="Loading balances" className="pocket-shimmer mx-auto block h-10 w-44 rounded-xl bg-white/15 dark:bg-gray-950/10"/>
  const activityReady = !authenticated || activity.resolved

  useEffect(()=>{if(authenticated&&email)void import('./PocketSwapPage').catch(()=>{})},[authenticated,email])
  const open = async(path: string) => {
    const attempt=++opening.current
    setOpeningSwap(path===POCKET_ROUTES.swap)
    if(path===POCKET_ROUTES.swap){
      await import('./PocketSwapPage').catch(()=>{})
      if(opening.current!==attempt)return
      setOpeningSwap(false)
    }
    if(path===POCKET_ROUTES.swap)startTransition(()=>{void navigate(POCKET_BASE_PATH + path)})
    else navigate(POCKET_BASE_PATH + path, path===POCKET_ROUTES.xpay?{state:{xpayOrigin:'stablecoins'}}:undefined)
  }
  const toggleBalance = () => setBalanceVisible(current => { window.localStorage.setItem(BALANCE_VISIBLE_KEY, String(!current)); return !current })

  return <PocketRouteShell active="home" onSelect={tab => open(navPath(tab))}>
    <section data-pocket-balance-card className="flex min-h-[336px] flex-col overflow-hidden rounded-[26px] bg-gray-950 px-5 pb-3 pt-4 text-white shadow-[0_18px_48px_rgba(15,23,42,0.14)] dark:bg-white dark:text-gray-950">
      <div className="flex min-h-10 items-center justify-between gap-3">
        <PocketHeaderIdentity onBalanceCard />
        <div className="flex items-center gap-1">
          {!predictionTestMode&&<button type="button" aria-label="Scan to pay" onClick={() => open(POCKET_ROUTES.scan)} className="flex h-10 w-10 items-center justify-center rounded-full text-white/70 transition hover:bg-white/10 hover:text-white dark:text-gray-500 dark:hover:bg-gray-950/[0.06] dark:hover:text-gray-950"><QrCode className="h-5 w-5" /></button>}
          <PocketNotificationButton onBalanceCard />
        </div>
      </div>
      <div className="relative flex flex-1 items-center justify-center">
        <div className="min-w-0 w-full pt-6 text-center">
          <div className="flex items-center justify-center px-6"><div data-pocket-balance-label className="inline-flex items-center gap-1.5">
            <p className="text-sm font-medium text-white/60 dark:text-gray-500">Total balance</p>
            <button type="button" onClick={toggleBalance} className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white/65 hover:bg-white/10 dark:text-gray-500 dark:hover:bg-gray-950/[0.06]" aria-label={balanceVisible ? 'Hide balances' : 'Show balances'}>
              {balanceVisible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
            </button>
          </div></div>
          <div className="mt-1.5 flex min-h-16 items-center justify-center">
            <p className="min-w-0 text-[clamp(2rem,10vw,2.75rem)] font-semibold tabular-nums tracking-tight"><span className="relative inline-block"><span data-pocket-total-amount>{totalDisplay}</span></span></p>
          </div>
          {pocketCashEnabled&&balanceVisible&&<p className="mt-2 text-center text-xs font-medium text-white/60 dark:text-gray-500">Cash balance</p>}
          <div className="mt-2 flex h-8 items-center justify-center">
            {balanceVisible && <button type="button" aria-label="Change display currency" aria-haspopup="dialog" aria-expanded={currencyOpen} onClick={() => setCurrencyOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-4 text-xs font-medium tabular-nums transition hover:bg-white/15    dark:bg-gray-950/[0.07] dark:hover:bg-gray-950/10">
              <MoneyText>{pocketCashEnabled ? shownCash===null ? <PocketAmountShimmer label="Updating cash balance"/> : !showNgn ? formatPocketFiatAmount(shownCash!,'USD') : fx.quote ? formatPocketFiatAmount(shownCash!*fx.quote.rate,currency==='UGX'?'UGX':'NGN') : fx.loading ? <PocketAmountShimmer label="Updating display currency"/> : currency : !showNgn ? 'USD' : balancesVisible && fx.quote ? formatPocketFiatAmount(displayTotal * fx.quote.rate, currency === 'UGX' ? 'UGX' : 'NGN') : fx.loading || (!balancesVisible && !xlayer.unavailable && !bsc.unavailable && !native.unavailable&&!eurc.unavailable) ? <PocketAmountShimmer label="Updating display currency" /> : currency}</MoneyText>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>}
          </div>
        </div>
      </div>
      <div className="mt-2 flex justify-center">
        <button type="button" aria-haspopup="dialog" aria-expanded={assetsOpen} onClick={() => setAssetsOpen(true)} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-4 text-xs font-medium transition hover:bg-white/15 dark:bg-gray-950/[0.07] dark:hover:bg-gray-950/10">Assets<ChevronRight className="h-3.5 w-3.5" /></button>
      </div>
    </section>
    <PocketWalletUpdateCard key={email} notice={pocketWalletPreparationNotice(wallets.walletUpdate, wallets.wallets)} onReview={() => open(POCKET_ROUTES.profile + "?feature=wallet-setup")} />


    <section className="grid grid-cols-4 gap-2">
      {(predictionTestMode?[
        { label: 'Send', icon: <Send className="h-6 w-6" />, path: POCKET_ROUTES.transfer },
        { label: 'Bills', icon: <Receipt className="h-6 w-6" />, path: POCKET_ROUTES.bills },
        { label: 'Convert', icon: <ArrowLeftRight className="h-6 w-6" />, path: POCKET_ROUTES.swap, locked:false },
        { label: 'Receive', icon: <Deposit className="h-6 w-6" />, path: POCKET_ROUTES.receive },
      ]:[
        { label: 'Send', icon: <Send className="h-6 w-6" />, path: POCKET_ROUTES.transfer },
        { label: 'Bills', icon: <Receipt className="h-6 w-6" />, path: POCKET_ROUTES.bills },
        { label: 'Convert', icon: <ArrowLeftRight className="h-6 w-6" />, path: POCKET_ROUTES.swap },
        { label: 'Receive', icon: <Deposit className="h-6 w-6" />, path: POCKET_ROUTES.receive },
      ]).map(item => <PocketHomeAction key={item.label} label={item.label} locked={'locked' in item && item.locked===true} busy={item.path===POCKET_ROUTES.swap&&openingSwap} icon={item.icon} onClick={() => open(item.path)} />)}
    </section>

    <section className="pt-2">
      <div className="flex items-center justify-between"><div><p className="text-base font-semibold text-gray-950 dark:text-white">Recent activity</p></div><button type="button" onClick={() => open(POCKET_ROUTES.activity)} className="flex items-center gap-1 text-xs font-medium text-gray-500 dark:text-gray-400">View all<ChevronRight className="h-3.5 w-3.5" /></button></div>
      <div className="mt-3">{!activityReady ? <PocketRecentActivitySkeleton /> : recent.length ? <PocketActivityList homeRate={{currency,rate:fx.quote?.rate,loading:fx.loading}} pricing={native.busy || eurc.busy || xlayer.balanceBusy || bsc.busy} holdings={[...native.rows,...eurc.rows,...xlayer.holdings,...celo.holdings,...bsc.holdings]} rows={recent} onSelect={setSelectedActivity}/> : <p className="py-8 text-center text-xs font-medium text-gray-500 dark:text-gray-400">{activity.error || 'Your completed payments will appear here.'}</p>}</div>
    </section>
    {currencyOpen && <PocketDisplayCurrencyPicker current={currency} busy={currencyProfile.busy} error={currencyProfile.error} onBack={() => setCurrencyOpen(false)} onSelect={next => persistPocketCurrency(email,next,currencyProfile.saveDisplayCurrency)} />}
    {assetsOpen && <PocketAssetsSheet cash={pocketCashEnabled?shownCash:undefined} formatValue={usd=>{
      if(currency==='USDC')return usd>0&&usd<0.01?'<$0.01':formatPocketFiatAmount(usd,'USD')
      if(fx.quote?.currency===currency&&fx.quote.rate>0&&!fx.quote.stale&&fx.quote.expiresAt+30000>Date.now())return formatPocketFiatAmount(usd*fx.quote.rate,currency)
      return fx.loading?<PocketAmountShimmer label="Updating display currency"/>:'Unavailable'
    }} unavailable={balanceUnavailable} total={displayTotal} lastKnownTotal={lastTotal} complete={balancesVisible} visible={balanceVisible} onClose={() => setAssetsOpen(false)} holdings={[...eurc.rows.map(row=>({id:'EURC:'+row.network,symbol:'EURC',icon:'/brand/eurc.png',network:row.network==='base'?'Base':'Arc',networkIcon:row.network==='base'?'/brand/base-logo.jpeg':'/brand/arc-logo.jpeg',quantity:row.quantity??0,valueUsd:row.valueUsd,known:row.quantity!==null,stale:row.status==='error'||eurc.unavailable,valueLoading:eurc.busy})),...native.rows.filter(row=>row.network==='base'||row.network==='solana').map(row=>{const asset=pocketNativeOnNetwork(row.network)!,network=NETWORKS.find(n=>n.key===row.network)!;return {id:'native:'+row.network,symbol:asset.symbol,icon:asset.icon,network:network.label,networkIcon:network.logo,quantity:row.quantity??0,valueUsd:row.valueUsd,known:row.quantity!==null,stale:row.status==='error'||native.unavailable,valueLoading:native.busy}}),...NETWORKS.filter(network=>['base','arc','solana'].includes(network.key)).map(network => {
      const row = wallets.displayRows.find(item => item.key === network.key)
      return {id:'USDC:'+network.key,symbol:'USDC',icon:'/brand/usdc-circle-logo.png',network:network.label,networkIcon:network.logo,quantity:row?.balance ?? 0,valueUsd:row?.balance ?? 0,known:!authenticated || Boolean(row?.known),stale:row?.stale}
    }), ...(pocketUsdtEnabled ? usdt.rows.filter(row=>['base','arc','solana'].includes(row.network)).map(row => {const network=NETWORKS.find(item=>item.key===row.network)!;return {id:'USDT:'+row.network,symbol:'USDT',icon:'/brand/usdt.svg',network:network.label,networkIcon:network.logo,quantity:row.balance,valueUsd:row.balance,known:row.known,stale:row.stale}}) : [])]} />}
    {selectedActivityRow && <PocketActivityReceipt row={selectedActivityRow} onClose={() => setSelectedActivity(null)} />}
  </PocketRouteShell>
}
