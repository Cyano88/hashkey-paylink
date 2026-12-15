import {yearContract,longTermMarketsEnabled} from '../lib/yearContract'
import PocketMarketTape from '../components/PocketMarketTape'
import {useCallback,useRef,useState} from 'react'
import {useLocation,useNavigate,useSearchParams} from 'react-router-dom'
import PocketMarketPulse,{PulseLink,useMarketPulse} from '../components/PocketMarketPulse'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBitcoinPrediction, {MarketExpiredError,type BitcoinMarket} from '../components/PocketBitcoinPrediction'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketWalletController from '../controllers/usePocketWalletController'
import type {SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {POCKET_BASE_PATH, POCKET_ROUTES, pocketApiUrl} from '../lib/pocketRoutes'

import usePocketPredictionValue from '../hooks/usePocketPredictionValue'
import {PortfolioBag,Search,X} from '../components/PocketIcons'
import PocketPoweredByWorld from '../components/PocketPoweredByWorld'
import PocketMarketCards,{assetNames,type MarketCard} from '../components/PocketMarketCards'
import PocketPredictionFunds from '../components/PocketPredictionFunds'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {pocketPredictionMoney} from '../lib/pocketPredictionMoney'
import PocketAmountShimmer from '../components/PocketAmountShimmer'
export default function PocketPredictionsPage({funds=false}:{funds?:boolean}){
  const location=useLocation()
  const [params,setParams]=useSearchParams()
  const requestedTicker=params.get('market')||''
  const ticker=!longTermMarketsEnabled&&yearContract(requestedTicker)?'':requestedTicker
  const series=ticker.split('-')[0]
  const tapeAsset=!ticker&&params.get('pulse')==='1'?params.get('asset')||'':''
  const contract=yearContract(ticker)
  const asset=contract?.asset||(/^(BTC|SOL|ETH|HYPE|XRP|ZEC)$/.test(tapeAsset)?tapeAsset:'')||series.match(/^WX(BTC|ANT|NVDA|ZEC|ETH|SOL|HYPE|XRP)[1-9][0-9]*M$/)?.[1]||''
  const name=contract?.name||assetNames[asset] || asset
  const duration=Number(params.get('duration'))||0
  const filter=duration===-1&&!longTermMarketsEnabled?0:duration
  const [expanded,setExpanded]=useState('')
  const yearBoard=useRef<{cards:MarketCard[];at:number}|null>(null)
  const [search,setSearch]=useState<string|null>(null)
  const searchInput=useRef<HTMLInputElement>(null)
  const board=useRef<{cards:MarketCard[];at:number}|null>(null)
  const discovering=!funds&&!asset
  const [visible,setVisible]=useState(()=>localStorage.getItem('pocket.balanceVisible')!=='false')
  function toggle(){localStorage.setItem('pocket.balanceVisible',String(!visible));setVisible(!visible)}
  const value=usePocketPredictionValue({enabled:true,includeCash:true,refreshMs:funds||Boolean(asset)?30000:60000})
  const currency=usePocketDisplayCurrency()
  const portfolioFx=usePocketFxQuote(1,currency!=='USDC',currency==='UGX'?'UGX':'NGN',true)
  const amount=!visible?String.fromCharCode(0x2022).repeat(4):value.total===null?<PocketAmountShimmer label="Loading portfolio value" className="w-20"/>:pocketPredictionMoney(value.total,currency,portfolioFx.quote)??'—'
  const navigate=useNavigate(), {authenticated,email,getAccessToken}=usePocketIdentity()
  const walletController=usePocketWalletController({authenticated,email,getAccessToken})
  const solanaSessionFor=useCallback((address:string)=>()=>walletController.getSolanaSession(address) as unknown as Promise<SolanaEmailSession>,[walletController])
  const read=useCallback(async(query:{ticker:string;side:'up'|'down';units:string}|null,signal:AbortSignal)=>{
    const token=await getAccessToken()
    if(!token)throw Error('Sign in to Pocket.')
    const search='?'+new URLSearchParams({series,...(query??{view:'detail',...(yearContract(ticker)?{contract:ticker}:{})}),...(query?{payment:'CASH'}:{}),...(query&&value.address?{wallet:value.address}:{})})
    const result=await fetch(pocketApiUrl('/api/pocket/world/preview'+search),{
      signal,cache:'no-store',headers:{authorization:'Bearer '+token},
    })
    if(result.status===409)throw new MarketExpiredError()
    if(result.status===422&&query){
      const {code}=await result.json()
      throw Error(code==='amount_too_small'?'amount_too_small':'route_not_found')
    }
    if(!result.ok)throw Error('Market preview unavailable.')
    const data=await result.json()
    if(typeof data.ticker!=='string')throw Error('Market preview unavailable.')
    if(yearContract(ticker)&&data.ticker!==ticker)throw new MarketExpiredError()
    if(query&&data.inputMint!=='CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH')throw Error('World CASH pricing unavailable.')
    if(query&&data.ticker!==query.ticker)throw new MarketExpiredError()
    return data
  },[getAccessToken,series,ticker,value.address])
  const [chartSlot,setChartSlot]=useState<HTMLSpanElement|null>(null)
  const viewingPulse=!contract&&!!asset&&!funds&&params.get('pulse')==='1'
  const pulse=useMarketPulse(!contract&&!funds&&authenticated?asset:'',getAccessToken,viewingPulse)
  const openPulse=(market:BitcoinMarket)=>{
    const next=new URLSearchParams(params)
    next.set('pulse','1')
    const price=Number(market.target?.match(/\$([\d,]+(?:\.\d+)?)/)?.[1].replace(/,/g,''))
    const until=market.closesAt*1000
    const round=Number.isFinite(price)&&price>0&&until>Date.now()?{price,until}:undefined
    setParams(next,{state:{fromMarket:true,round}})
  }
  const open=(path:string)=>navigate(POCKET_BASE_PATH+path)
  return <PocketRouteShell active="services" contentKey={!funds&&ticker?'market:'+ticker:undefined} scrollKey={funds?undefined:viewingPulse?'pulse':ticker?'round':filter===-1?'long':'markets'} refreshEnabled={false} onSelect={tab=>open(tab==='profile'?POCKET_ROUTES.profile:tab==='services'?POCKET_ROUTES.services:POCKET_ROUTES.home)}>
    {viewingPulse?<><PocketFlowHeader centered title="Market pulse" rightAction={<span ref={setChartSlot}/> } onBack={()=>{if(location.state?.fromMarket)navigate(-1);else{const next=new URLSearchParams(params);next.delete('pulse');next.delete('asset');setParams(next,{replace:true})}}}/><PocketMarketPulse slot={chartSlot} round={asset==='ANT'||asset==='NVDA'?undefined:location.state?.round} pulse={pulse} asset={asset} name={name}/></>:<>
    <PocketFlowHeader title={funds?'Portfolio':'Markets'} centered={!discovering} wideActions
      rightAction={!funds&&<span className={discovering?"flex w-[136px] max-w-[46vw] items-center gap-1":"flex w-[88px] items-center"}>
        {discovering&&<button type="button" aria-label="Search markets" aria-expanded={search!==null} className="grid h-11 w-11 shrink-0 place-items-center" onClick={()=>{
          if(search!==null){setSearch(null);return}
          setSearch('')
          requestAnimationFrame(()=>searchInput.current?.focus())
        }}><Search className="h-5 w-5"/></button>}
        <button aria-label={'Portfolio, '+(typeof amount==='string'?amount:'loading')} className="flex min-w-0 flex-1 min-h-11 items-center justify-end gap-1.5 text-sm font-semibold tabular-nums text-emerald-600 dark:text-emerald-400" onClick={()=>open(POCKET_ROUTES.predictionFunds)}><span className="min-w-0 truncate text-emerald-700 dark:text-emerald-300">{amount}</span><PortfolioBag className="h-5 w-5 shrink-0 text-gray-600 dark:text-gray-300"/></button>
      </span>}
      onBack={()=>{if(funds||asset)navigate(-1);else if(search!==null)setSearch(null);else open(POCKET_ROUTES.services)}}/>
    {discovering&&search!==null&&<div className="flex items-center gap-2 rounded-2xl bg-gray-100 pl-4 dark:bg-white/[0.06]">
      <input ref={searchInput} aria-label="Search by name or symbol" placeholder="Search by name or symbol" enterKeyHint="search" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        className="min-h-12 min-w-0 flex-1 bg-transparent text-base outline-none" value={search} onChange={e=>{setExpanded('');setSearch(e.target.value)}}
        onKeyDown={e=>{if(e.key==='Escape')setSearch(null);if(e.key==='Enter')e.currentTarget.blur()}}/>
      <button type="button" aria-label={search?'Clear search':'Close search'} className="grid h-11 w-11 place-items-center" onClick={()=>{
        if(search){setSearch('');searchInput.current?.focus()}else setSearch(null)
      }}><X className="h-5 w-5"/></button>
    </div>}
    {!funds&&!asset&&authenticated&&<PocketMarketTape readToken={getAccessToken} onOpen={symbol=>{
      const next=new URLSearchParams(params)
      next.set('pulse','1');next.set('asset',symbol)
      setParams(next,{state:{fromMarket:true}})
    }}/>}
    {funds?<PocketPredictionFunds onOpenPosition={marketTicker=>navigate(POCKET_BASE_PATH+POCKET_ROUTES.predictions+'?market='+encodeURIComponent(marketTicker))} onExploreMarkets={()=>open(POCKET_ROUTES.predictions)} visible={visible} toggle={toggle} value={value} getSolanaSession={value.address?solanaSessionFor(value.address):undefined}/>:asset?null:<PocketMarketCards key={filter===-1?'long':'short'} expanded={expanded} onExpand={setExpanded} enabled={authenticated} snapshot={filter===-1?yearBoard:board} search={search??''} readToken={getAccessToken} filter={filter} onFilter={n=>{setExpanded('');setParams(n?{duration:String(n)}:{},{replace:true})}} onOpen={card=>{setParams({...filter?{duration:String(filter)}:{},market:card.ticker})}}/>}
    {funds&&<PocketPoweredByWorld/>}
    </> }
    {!funds&&ticker&&asset&&<div hidden={viewingPulse} className={viewingPulse?'hidden':'contents'}>
      <PocketBitcoinPrediction suspended={viewingPulse} longTerm={!!contract} pulseLink={contract?undefined:market=><PulseLink pulse={pulse} open={()=>openPulse(market)}/>} key={ticker+':'+value.address} positions={value.items} positionsFailed={value.positionsFailed} hidden={!visible} read={read} address={value.address || ''} asset={asset} name={name} available={value.cash??undefined} onDeposit={()=>open(POCKET_ROUTES.predictionFunds)} getAccessToken={getAccessToken} getSolanaSession={value.address?solanaSessionFor(value.address):undefined}/>
    </div>}
  </PocketRouteShell>
}
