import {WorldReceiptUnits} from './PocketWorldReceipt'
import {usePredictionSolRate} from '../hooks/usePredictionSolRate'
import {predictionEquivalent,signedPredictionPnl} from '../lib/pocketPredictionMoney'
import {yearContract} from '../lib/yearContract'
import {yearCloseDate} from './PocketYearList'
import PocketEquityOddsChart from './PocketEquityOddsChart'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import type {PredictionRow} from '../hooks/usePocketPredictionValue'
import {outcomeCents,durationLabel} from './PocketMarketCards'
import {pocketPredictionWindow} from '../lib/pocketPredictionTime'
import PocketPredictionMarketChart from './PocketPredictionMarketChart'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import PocketAmountKeypad from './PocketAmountKeypad'
import PocketAmountShimmer from './PocketAmountShimmer'
import {MoneyText} from '../../components/MoneyText'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketBottomSheet from './PocketBottomSheet'
import PocketFundingAction from './PocketFundingAction'
import PocketPredictionOrderAction from './PocketPredictionOrderAction'
import PocketTransactionSheet from './PocketTransactionSheet'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import PocketLocalEquivalent from './PocketLocalEquivalent'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {pocketPredictionMoney} from '../lib/pocketPredictionMoney'
import {PocketPredictionDetailSkeleton} from './PocketPredictionLoading'
import type {SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'

import PocketConfirmationDetails from './PocketConfirmationDetails'
import {ChevronDown} from './PocketIcons'

export class MarketExpiredError extends Error {}

type Observation = {ts:number;percentage:number}
export type BitcoinMarket = {paused?:boolean;ticker:string;title:string;target:string;opensAt:number;yesAsk?:string|null;noAsk?:string|null;points:Observation[];rules:string;closesAt:number}
type Quote = {needsSol?:boolean;feeLamports?:number|null;fundingLamports?:number|null;ticker:string;side:'up'|'down';inputUnits:string;outcomeUnits:string;minimumOutcomeUnits:string;closesAt:number}
type Query = {ticker:string;side:'up'|'down';units:string}

const solCost=(lamports:number)=>(lamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})+' SOL'
const displayUsdcUnits=(units:string)=>new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:6}).format(Number(BigInt(units))/1e6)
function amountUnits(amount:string) {
  if (!/^\d{1,9}(?:\.\d{0,6})?$/.test(amount)) return ''
  const [whole,fraction='']=amount.split('.')
  const units=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'))
  return units>0n?String(units):''
}
function MarketCountdown({close}:{close:number}){
  const remaining=()=>Math.max(0,Math.ceil(close-Date.now()/1000))
  const [seconds,setSeconds]=useState(remaining)
  useEffect(()=>{
    let timer:ReturnType<typeof setInterval>
    const tick=()=>setSeconds(remaining())
    const sync=()=>{clearInterval(timer);tick();if(!document.hidden)timer=setInterval(tick,1000)}
    sync();document.addEventListener('visibilitychange',sync)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync)}
  },[close])
  return <span role="timer" aria-label="Time remaining" className="text-xl font-semibold tabular-nums text-[#008858] dark:text-[#00df91]">{String(Math.floor(seconds/60)).padStart(2,'0')}:{String(seconds%60).padStart(2,'0')}</span>
}
import PocketWorldCashIcon from './PocketWorldCashIcon'
export default function PocketBitcoinPrediction({onDeposit,longTerm=false,suspended=false,pulseLink,read,available,address,asset,name,positions,positionsFailed,hidden,getAccessToken,getSolanaSession}:{onDeposit?:()=>void;longTerm?:boolean;suspended?:boolean;pulseLink?:(market:BitcoinMarket)=>ReactNode;positions?:PredictionRow[];positionsFailed?:boolean;hidden:boolean;address:string;asset:string;name:string;available?:number;getAccessToken?:()=>Promise<string|null>;getSolanaSession?:()=>Promise<SolanaEmailSession>;read:(query:Query|null,signal:AbortSignal)=>Promise<unknown>}) {
  const displayCurrency=usePocketDisplayCurrency()
  const fx=usePocketFxQuote(1,displayCurrency!=='USDC',displayCurrency==='UGX'?'UGX':'NGN',true)
  const [market,setMarket]=useState<BitcoinMarket|null>(null)
  const [orderBusy,setOrderBusy]=useState(false)
  const [orderResult,setOrderResult]=useState<string|null>(null)
  const [placedOrder,setPlacedOrder]=useState<{title:string;asset:string;side:'up'|'down';inputUnits:string;txHash?:string;filledInputUnits?:string;partialFill?:boolean}|null>(null)
  const holdReview=orderBusy||Boolean(orderResult)||Boolean(placedOrder)
  const [side,setSide]=useState<'up'|'down'|null>(null)
  const [showRules,setShowRules]=useState(false)
  const [amount,setAmount]=useState('')
  const [quote,setQuote]=useState<Quote|null>(null)
  const [error,setError]=useState(''), [loading,setLoading]=useState(false), [revision,reload]=useState(0)
  const [offersUntil,setOffersUntil]=useState(0)
  useEffect(()=>{
    if(!offersUntil)return
    const timer=setTimeout(()=>setOffersUntil(0),Math.max(0,offersUntil-Date.now()))
    return ()=>clearTimeout(timer)
  },[offersUntil])
  const [marketError,setMarketError]=useState(false),[rotating,setRotating]=useState(false)
  const controller=useRef<AbortController|null>(null)
  const sol=usePredictionSolRate(Boolean(quote),getAccessToken)
  const cost=(n:number)=><WorldReceiptUnits fee amount={solCost(n).split(' ')[0]} symbol="SOL" equivalent={sol?predictionEquivalent(n/1e9*sol,displayCurrency,fx.quote):null}/>
  const reader=useRef(read)
  useEffect(()=>{reader.current=read},[read])
  const units=amountUnits(amount)
  useEffect(()=>{
    if(suspended||holdReview)return
    const request=new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let failures=0
    let pending=false
    async function load(){
      clearTimeout(timer)
      if(request.signal.aborted||pending||document.hidden)return
      pending=true
      const attempt=new AbortController()
      const stop=()=>attempt.abort()
      request.signal.addEventListener('abort',stop)
      const timeout=setTimeout(stop,17000)
      try{
        const m=await reader.current(null,attempt.signal) as BitcoinMarket
        if(attempt.signal.aborted)throw Error()
        if(!m?.ticker || !Number.isFinite(m.closesAt))throw Error()
        if(m.closesAt*1000<=Date.now())throw new MarketExpiredError()
        if(request.signal.aborted)return
        setOffersUntil(Date.now()+25000)
        setMarket(prev=>/^WX(ANT|NVDA)5M-/.test(m.ticker)&&prev?.ticker===m.ticker&&!m.points?.length?{...m,points:prev.points}:m);setMarketError(false);setRotating(false);failures=0
        timer=setTimeout(load,/^WX(ANT|NVDA)5M-/.test(m.ticker)?5000:15000)
      }catch(cause){
        if(request.signal.aborted)return
        if(cause instanceof MarketExpiredError){if(longTerm){setMarket(null);setRotating(true);return}setMarket(null);setMarketError(false);setRotating(true);setMarketError(true);timer=setTimeout(load,5000);return}
        setMarketError(true)
        timer=setTimeout(load,Math.min(60000,5000*2**Math.min(failures++,4)))
      }finally{clearTimeout(timeout);request.signal.removeEventListener('abort',stop);pending=false}
    }
    const onVisibility=()=>{if(!document.hidden)void load();else clearTimeout(timer)}
    const online=()=>{failures=0;void load()}
    window.addEventListener('online',online)
    document.addEventListener('visibilitychange',onVisibility)
    void load()
    return ()=>{window.removeEventListener('online',online);document.removeEventListener('visibilitychange',onVisibility);request.abort();clearTimeout(timer);controller.current?.abort()}
  },[revision,suspended,longTerm,holdReview])
  useEffect(()=>{
    if (!market||holdReview) return
    const expire=()=>{if(Date.now()>=market.closesAt*1000){controller.current?.abort();setMarket(null);setMarketError(false);setRotating(true);setSide(null);setQuote(null);setError('');setAmount('');setLoading(false);reload(n=>n+1)}}
    const timer=setTimeout(expire,Math.max(0,market.closesAt*1000-Date.now())+20)
    document.addEventListener('visibilitychange',expire)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',expire)}
  },[market,holdReview])
  function resetPreview(){
    controller.current?.abort();setLoading(false);setQuote(null);setError('')
  }
  async function preview(){
    if(!market||market.paused||!side||!units||loading||available===undefined||Number(units)>Math.round(available*1e6))return
    if(longTerm&&!(side==='up'?market.yesAsk:market.noAsk)){setError('No offer for this outcome. Choose another side or check again later.');return}
    if(market.closesAt*1000<=Date.now()){setMarket(null);setRotating(true);reload(n=>n+1);return}
    resetPreview()
    const request=new AbortController();controller.current=request;setLoading(true)
    try{
      const q=await read({ticker:market.ticker,side,units},request.signal) as Quote
      if(q.ticker!==market.ticker||q.side!==side||q.inputUnits!==units||q.closesAt*1000<=Date.now()||!/^\d+$/.test(q.outcomeUnits)||!/^\d+$/.test(q.minimumOutcomeUnits))throw Error()
      if(!request.signal.aborted)setQuote(q)
    }catch(cause){
      if(request.signal.aborted)return
      if(cause instanceof MarketExpiredError||Date.now()>=market.closesAt*1000){setSide(null);setAmount('');setMarket(null);setRotating(true);reload(n=>n+1);return}
      const reason=cause instanceof Error?cause.message:''
      setError(reason==='route_not_found'?'No quote for this amount. Try a different amount or outcome.':reason==='amount_too_small'?'Below the current market minimum. Enter a larger amount.':'Could not build the order estimate. Your balance has not changed.')
    }
    finally{if(!request.signal.aborted)setLoading(false)}
  }
  useEffect(()=>{
    if(!market?.paused||orderBusy||orderResult||!side)return
    controller.current?.abort()
    setQuote(null);setAmount('');setSide(null);setError('');setLoading(false)
  },[market?.paused,orderBusy,orderResult,side])
  const displayMoney=(n:number)=>pocketPredictionMoney(n,displayCurrency,fx.quote)??'Value unavailable'
  const orderingReady=Boolean(address&&getAccessToken&&getSolanaSession)
  if(!market&&longTerm&&rotating)return <p className="py-12 text-center text-sm" role="status">This market has closed. Go back to explore open markets.</p>
  if(!market)return <PocketPredictionDetailSkeleton message={marketError?(rotating?'The next market is not ready yet.':'Market details could not be refreshed.'):undefined} onRefresh={()=>reload(n=>n+1)}/>
  const contract=yearContract(market.ticker)
  const outcome=(v:string)=>contract?(v==='up'?'Yes':'No'):(v==='up'?'Up':'Down')
  const choice=(v:string)=>contract?outcome(v)+' · '+contract.label:name+' '+outcome(v)
  const unavailable=(v:string)=>!!contract&&!(v==='up'?market.yesAsk:market.noAsk)
  const held=positions?.filter(p=>p.ticker===market.ticker&&Number(p.size)>0)??[]
  function closeEntry(){setOrderResult(null);resetPreview();setSide(null);setAmount('')}
  return <section className="flex min-h-0 flex-1 flex-col gap-5 text-gray-950 dark:text-white">
    {contract?<header className="space-y-3">
      <div className="flex items-center gap-3"><PocketPredictionAssetIcon asset={asset} size={40}/><div><h2 className="text-lg font-semibold">{name}</h2><p className="text-xs text-gray-600 dark:text-gray-400">Closes {yearCloseDate(market.closesAt)}</p></div></div>
      <h3 className="text-xl font-semibold leading-snug">{contract.question}</h3>
    </header>:
    <div className="flex items-center justify-between gap-3">
      <div><div className="flex items-center gap-2"><PocketPredictionAssetIcon asset={asset} size={40}/><h2 className="text-xl font-semibold tracking-tight">{name} <span className="text-gray-500">&middot;</span> {durationLabel(Math.round((market.closesAt-market.opensAt)/60))}</h2></div>
      <p className="mt-1 pl-[48px] text-sm text-gray-600 dark:text-gray-400">{pocketPredictionWindow(market.opensAt,market.closesAt)}</p></div>
      <div className="flex flex-col items-end gap-1"><span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500"/>Live</span><MarketCountdown key={market.ticker} close={market.closesAt}/></div>
    </div>}
    {contract||asset==='ANT'||asset==='NVDA'?<PocketEquityOddsChart longTerm={!!contract} name={name} market={market}/>:<PocketPredictionMarketChart suspended={suspended} key={market.ticker} asset={asset} open={market.opensAt} close={market.closesAt} target={market.target} getAccessToken={getAccessToken}/>}
    <div>
    {pulseLink?.(market)}
    <button aria-expanded={showRules} onClick={()=>setShowRules(!showRules)} className="flex min-h-11 w-full items-center justify-between py-2 text-sm font-medium text-gray-700 dark:text-gray-300">How it resolves<ChevronDown className={'h-4 w-4 transition-transform '+(showRules?'rotate-180':'')}/></button>
    {showRules&&<p className="text-sm leading-relaxed text-gray-600 dark:text-gray-400">{market.rules}</p>}
    </div>
    {marketError||offersUntil<=Date.now()?<p role="status" className="mt-auto py-3 text-center text-sm text-gray-500">Refreshing offers</p>:market.paused?<p role="status" className="mt-auto py-3 text-center text-sm text-gray-600 dark:text-gray-400">Waiting for quotes. Trading is available when offers return.</p>:<div className="mt-auto grid grid-cols-2 gap-3">{(['up','down'] as const).map(value=><button key={value} disabled={unavailable(value)} className={'disabled:opacity-50 min-h-14 rounded-2xl border font-semibold transition-colors '+(value==='up'?'border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-100':'border-rose-300 bg-rose-50 text-rose-950 hover:bg-rose-100 dark:border-rose-950 dark:bg-rose-950/40 dark:text-rose-100')} onClick={()=>{if(Date.now()>=Math.min(offersUntil,market.closesAt*1000))return;resetPreview();setSide(value)}}>{outcome(value)} {unavailable(value)?'· No offer':outcomeCents(value==='up'?market.yesAsk:market.noAsk)}</button>)}</div>}
    {held.length>0&&<section aria-label="Your position" className="space-y-3 border-t border-gray-200 pt-4 dark:border-neutral-800"><h3 className="text-sm font-semibold">Your position</h3><ul className="divide-y divide-gray-100 dark:divide-neutral-800">{held.map(p=>{const pnl=p.pnlUsd;const positionSide=/^(yes|up)$/i.test(p.side)?'up':'down';const value=hidden?'Hidden':typeof p.usd==='number'?displayMoney(p.usd):null;const display=hidden?'Hidden':positionsFailed?'Refreshing…':typeof pnl==='number'?signedPredictionPnl(pnl,displayCurrency,fx.quote):'Checking P&L';const tone=hidden||positionsFailed?'text-gray-500 dark:text-gray-400':typeof pnl==='number'&&pnl>0?'text-emerald-700 dark:text-emerald-300':typeof pnl==='number'&&pnl<0?'text-rose-700 dark:text-rose-300':'text-gray-600 dark:text-gray-300';return <li key={p.id} className="flex items-center justify-between gap-3 py-3 text-sm"><div className="flex min-w-0 items-center gap-3"><PocketPredictionAssetIcon asset={asset} size={36}/><div className="min-w-0"><p className="truncate font-medium">{choice(positionSide)}</p><p className="mt-0.5 text-xs tabular-nums text-gray-500 dark:text-gray-400">{value===null?'Checking value':value+' value'}</p></div></div><div className="shrink-0 text-right"><p className="text-[11px] text-gray-500 dark:text-gray-400">P&amp;L</p><p className={'mt-0.5 text-sm font-semibold tabular-nums '+tone}>{display}</p></div></li>})}</ul></section>}
    {side&&(!market.paused||orderBusy||orderResult)&&<PocketBottomSheet dismissible={!orderBusy&&!loading} swipeToClose showCloseButton={false} dismissOnBackdrop={false} title={quote?'Review prediction':contract?name+' '+outcome(side):choice(side)} onClose={closeEntry} onBack={quote&&!orderResult?()=>setQuote(null):undefined}>
      {!orderBusy&&!loading&&<button type="button" className="sr-only focus:not-sr-only" onClick={closeEntry}>Close</button>}
      {quote ? <div className="space-y-4">
        <PocketConfirmationDetails amount={displayUsdcUnits(quote.inputUnits)} amountContent={<WorldReceiptUnits symbol="CASH" amount={displayUsdcUnits(quote.inputUnits)}/>} equivalent={displayCurrency==='USDC'?undefined:predictionEquivalent(Number(quote.inputUnits)/1e6,displayCurrency,fx.quote)??undefined} rows={[
          ['Pay from','World balance'],
          ['Prediction',choice(quote.side)],
          ...(typeof quote.feeLamports==='number'?[['Network cost',cost(quote.feeLamports)] as [string,ReactNode]]:[]),
          ...(typeof quote.fundingLamports==='number'&&quote.fundingLamports>0?[['Account setup',cost(quote.fundingLamports)] as [string,ReactNode]]:[]),
          ...(typeof quote.feeLamports==='number'&&typeof quote.fundingLamports==='number'?[['Total to pay',<span className="inline-flex flex-wrap items-center justify-end gap-1.5"><PocketWorldCashIcon className="h-5 w-5"/><span>{displayUsdcUnits(quote.inputUnits)}</span><span>+ {solCost(quote.feeLamports+quote.fundingLamports)}</span></span>] as [string,ReactNode]]:[])
        ]}/>
        {quote.needsSol&&<p role="alert" className="pocket-bank-payment-error">Add SOL to your Solana wallet to place this prediction.</p>}
        {quote.needsSol?<PocketFundingAction asset="SOL" network="solana" address={address} flow="prediction" showHint={false} onReturn={()=>{setQuote(null);setError('')}} onCancel={()=>{}}><></></PocketFundingAction>:orderResult?<div className="space-y-3"><p role="status" className="text-center text-sm">{orderResult}</p><button className="pocket-cta-primary w-full" onClick={()=>{setOrderResult(null);closeEntry()}} disabled={orderBusy}>Done</button></div>:orderingReady?<PocketPredictionOrderAction ticker={quote.ticker} side={quote.side} inputUnits={quote.inputUnits} getAccessToken={getAccessToken!} getSolanaSession={getSolanaSession!} onBusyChange={setOrderBusy} onReview={next=>setQuote(next)} onCompleted={summary=>{window.dispatchEvent(new Event('pocket:prediction-refresh'));setPlacedOrder({title:contract?choice(quote.side):choice(quote.side)+' · '+durationLabel(Math.round((market.closesAt-market.opensAt)/60)),asset,side:quote.side,inputUnits:quote.inputUnits,txHash:summary.txHash,filledInputUnits:summary.filledInputUnits,partialFill:summary.partialFill});closeEntry()}} onFailed={msg=>setOrderResult(msg)}/>:<div className="space-y-3"><p role="status" className="text-center text-sm text-gray-500">Connect your Pocket wallet to continue.</p><button className="pocket-cta-primary w-full" onClick={closeEntry}>Done</button></div>}
      </div>:<div>

        <PocketTransactionDetails rows={[
          ['World balance',hidden?'••••':available===undefined?<PocketAmountShimmer label="Loading available balance"/>:<WorldReceiptUnits amount={available.toLocaleString(undefined,{maximumFractionDigits:6})} symbol="CASH"/>]
        ]}/>
        <p aria-label="Prediction amount" className="mb-5 text-center text-2xl font-semibold"><WorldReceiptUnits amount={amount||'0.00'} symbol="CASH"/></p>
        <PocketAmountKeypad value={amount} presets={{disabled:!available,busy:loading,error:'',clearError:()=>setError(''),select(percent){resetPreview();setAmount((Math.floor(Math.round((available||0)*1e6)*percent/100)/1e6).toFixed(6).replace(/0+$/,'').replace(/\.$/,''))}}} disabled={loading} decimals={6} onChange={v=>{resetPreview();setAmount(v)}}/>
        {error&&<p role="alert" className="pocket-bank-payment-error mt-2">{error}</p>}
        {available===undefined||available<=0||Number(units)>Math.round(available*1e6)?<><p className="text-center text-sm">{available===undefined?'Check your World balance in Portfolio.':'Deposit USDC into your World balance to predict.'}</p><button className="pocket-cta-primary mt-3 w-full" onClick={onDeposit}>View portfolio</button></>:<button className="pocket-cta-primary pocket-bank-progress mt-3 w-full" aria-busy={loading} disabled={!units||loading||available===undefined} onClick={()=>void preview()}><span>Continue</span></button>}</div>}
    </PocketBottomSheet>}
    {placedOrder&&<PocketTransactionSheet title={placedOrder.title} headerIcon={<PocketPredictionAssetIcon asset={placedOrder.asset} size={16}/>} detailsHeroIcon={<PocketPredictionAssetIcon asset={placedOrder.asset} size={56}/>} predictSuccess state="successful" statusLabel={placedOrder.partialFill?'Prediction partially filled':'Prediction placed'} amountContent={<span className="flex flex-col items-center"><span className="inline-flex items-center gap-2"><PocketWorldCashIcon className="h-5 w-5"/><span>{displayUsdcUnits((placedOrder.filledInputUnits||placedOrder.inputUnits))}</span></span>{displayCurrency!=="USDC"&&<PocketLocalEquivalent amount={Number((placedOrder.filledInputUnits||placedOrder.inputUnits))/1e6} asset="USDC" className="mt-1 min-h-4 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400"/>}</span>} detailsReceipt detailsDoneLabel="Done" detailsRows={[
      ...(placedOrder.partialFill?[['Requested',<WorldReceiptUnits symbol="CASH" amount={displayUsdcUnits(placedOrder.inputUnits)}/>] as [string,ReactNode]]:[]),
      ['Paid with',<WorldReceiptUnits symbol="CASH" amount={displayUsdcUnits(placedOrder.filledInputUnits||placedOrder.inputUnits)}/>],
      ...(displayCurrency==='USDC'?[]:[['Value',<PocketLocalEquivalent amount={Number((placedOrder.filledInputUnits||placedOrder.inputUnits))/1e6} asset="USDC" className="text-right text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400"/>] as [string,ReactNode]]),
      ['Network','Solana'],...(placedOrder.txHash?[['Transaction',placedOrder.txHash] as [string,string]]:[])
    ]} footer={<PocketPoweredByWorld compact/>} onDone={()=>setPlacedOrder(null)}/>}
  </section>
}
