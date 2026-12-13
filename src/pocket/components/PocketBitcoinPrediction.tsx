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
import {ChevronDown,Loader2} from './PocketIcons'

export class MarketMinimumError extends Error {}
export class MarketExpiredError extends Error {}

type Observation = {ts:number;percentage:number}
export type BitcoinMarket = {ticker:string;title:string;target:string;opensAt:number;yesAsk?:string|null;noAsk?:string|null;points:Observation[];rules:string;closesAt:number}
type Quote = {shortfallLamports?:number;needsSol?:boolean;feeLamports?:number|null;fundingLamports?:number|null;ticker:string;side:'up'|'down';inputUnits:string;outcomeUnits:string;minimumOutcomeUnits:string;closesAt:number}
type Query = {ticker:string;side:'up'|'down';units:string}

const solCost=(lamports:number)=>'SOL '+(lamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})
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
export default function PocketBitcoinPrediction({read,available,address,asset,name,positions,hidden,getAccessToken,getSolanaSession}:{positions?:PredictionRow[];hidden:boolean;address:string;asset:string;name:string;available?:number;getAccessToken?:()=>Promise<string|null>;getSolanaSession?:()=>Promise<SolanaEmailSession>;read:(query:Query|null,signal:AbortSignal)=>Promise<unknown>}) {
  const displayCurrency=usePocketDisplayCurrency()
  const fx=usePocketFxQuote(1,displayCurrency!=='USDC',displayCurrency==='UGX'?'UGX':'NGN',true)
  const [market,setMarket]=useState<BitcoinMarket|null>(null)
  const [side,setSide]=useState<'up'|'down'|null>(null)
  const [showRules,setShowRules]=useState(false)
  const [amount,setAmount]=useState('')
  const [quote,setQuote]=useState<Quote|null>(null)
  const [error,setError]=useState(''), [loading,setLoading]=useState(false), [revision,reload]=useState(0)
  const [marketError,setMarketError]=useState(false),[rotating,setRotating]=useState(false)
  const controller=useRef<AbortController|null>(null)
  const reader=useRef(read)
  useEffect(()=>{reader.current=read},[read])
  const units=amountUnits(amount)
  useEffect(()=>{
    const request=new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let failures=0
    let pending=false
    async function load(){
      clearTimeout(timer)
      if(request.signal.aborted||pending||document.hidden)return
      pending=true
      try{
        const m=await reader.current(null,request.signal) as BitcoinMarket
        if(!m?.ticker || !Number.isFinite(m.closesAt))throw Error()
        if(m.closesAt*1000<=Date.now())throw new MarketExpiredError()
        if(request.signal.aborted)return
        setMarket(m);setMarketError(false);setRotating(false);failures=0
        timer=setTimeout(load,15000)
      }catch(cause){
        if(request.signal.aborted)return
        if(cause instanceof MarketExpiredError){setMarket(null);setMarketError(false);setRotating(true);timer=setTimeout(load,1000);return}
        setMarketError(true)
        timer=setTimeout(load,Math.min(60000,5000*2**Math.min(failures++,4)))
      }finally{pending=false}
    }
    const onVisibility=()=>{if(!document.hidden)void load();else clearTimeout(timer)}
    document.addEventListener('visibilitychange',onVisibility)
    void load()
    return ()=>{document.removeEventListener('visibilitychange',onVisibility);request.abort();clearTimeout(timer);controller.current?.abort()}
  },[revision])
  useEffect(()=>{
    if (!market) return
    const expire=()=>{if(Date.now()>=market.closesAt*1000){controller.current?.abort();setMarket(null);setMarketError(false);setRotating(true);setSide(null);setQuote(null);setError('');setAmount('');setLoading(false);reload(n=>n+1)}}
    const timer=setTimeout(expire,Math.max(0,market.closesAt*1000-Date.now())+20)
    document.addEventListener('visibilitychange',expire)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',expire)}
  },[market])
  function resetPreview(){
    controller.current?.abort();setLoading(false);setQuote(null);setError('')
  }
  async function preview(){
    if(!market||!side||!units||loading)return
    if(market.closesAt*1000<=Date.now()){setMarket(null);setRotating(true);reload(n=>n+1);return}
    resetPreview()
    const request=new AbortController();controller.current=request;setLoading(true)
    try{
      const q=await read({ticker:market.ticker,side,units},request.signal) as Quote
      if(q.ticker!==market.ticker||q.side!==side||q.inputUnits!==units||q.closesAt*1000<=Date.now()||!/^\d+$/.test(q.outcomeUnits)||!/^\d+$/.test(q.minimumOutcomeUnits))throw Error()
      if(!request.signal.aborted)setQuote(q)
    }catch(cause){
      if(request.signal.aborted)return
      if(cause instanceof MarketExpiredError||Date.now()>=market.closesAt*1000){setMarket(null);setRotating(true);reload(n=>n+1);return}
      setError(cause instanceof MarketMinimumError?'This amount is below the current market minimum. Enter a larger amount.':'Pocket could not get a price. Tap Continue to try again while the market is open.')
    }
    finally{if(!request.signal.aborted)setLoading(false)}
  }
  const [orderBusy,setOrderBusy]=useState(false)
  const [orderResult,setOrderResult]=useState<string|null>(null)
  const [placedOrder,setPlacedOrder]=useState<{title:string;asset:string;side:'up'|'down';inputUnits:string;txHash?:string;filledInputUnits?:string;partialFill?:boolean}|null>(null)
  const displayMoney=(n:number)=>pocketPredictionMoney(n,displayCurrency,fx.quote)??'Value unavailable'
  const orderingReady=Boolean(address&&getAccessToken&&getSolanaSession)
  if(!market)return <PocketPredictionDetailSkeleton message={marketError?(rotating?'The next market is not ready yet.':'Market details could not be refreshed.'):undefined} onRefresh={()=>reload(n=>n+1)}/>
  const held=positions?.filter(p=>p.ticker===market.ticker&&Number(p.size)>0)??[]
  function closeEntry(){resetPreview();setSide(null);setAmount('')}
  return <section className="flex min-h-0 flex-1 flex-col gap-5 text-gray-950 dark:text-white">
    <div className="flex items-center justify-between gap-3">
      <div><div className="flex items-center gap-2"><PocketPredictionAssetIcon asset={asset} size={40}/><h2 className="text-xl font-semibold tracking-tight">{name} <span className="text-gray-500">&middot;</span> {durationLabel(Math.round((market.closesAt-market.opensAt)/60))}</h2></div>
      <p className="mt-1 pl-[48px] text-sm text-gray-600 dark:text-gray-400">{pocketPredictionWindow(market.opensAt,market.closesAt)}</p></div>
      <div className="flex flex-col items-end gap-1"><span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500"/>Live</span><MarketCountdown key={market.ticker} close={market.closesAt}/></div>
    </div>
    <PocketPredictionMarketChart key={market.ticker} asset={asset} open={market.opensAt} close={market.closesAt} target={market.target} getAccessToken={getAccessToken}/>
    <button aria-expanded={showRules} onClick={()=>setShowRules(!showRules)} className="flex min-h-11 w-full items-center justify-between py-2 text-sm font-medium text-gray-700 dark:text-gray-300">How it resolves<ChevronDown className={'h-4 w-4 transition-transform '+(showRules?'rotate-180':'')}/></button>
    {showRules&&<p className="text-sm leading-relaxed text-gray-600 dark:text-gray-400">{market.rules}</p>}
    <div className="mt-auto grid grid-cols-2 gap-3">{(['up','down'] as const).map(value=><button key={value} className={'min-h-14 rounded-2xl border font-semibold transition-colors '+(value==='up'?'border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-100':'border-rose-300 bg-rose-50 text-rose-950 hover:bg-rose-100 dark:border-rose-950 dark:bg-rose-950/40 dark:text-rose-100')} onClick={()=>{resetPreview();setSide(value)}}>{value==='up'?'Up':'Down'}{' '+outcomeCents(value==='up'?market.yesAsk:market.noAsk)}</button>)}</div>
    {held.length>0&&<section aria-label="Your position" className="space-y-3 border-t border-gray-200 pt-4 dark:border-neutral-800"><h3 className="text-sm font-semibold">Your position</h3><ul className="divide-y divide-gray-100 dark:divide-neutral-800">{held.map(p=>{const pnl=p.pnlUsd;const positionSide=p.side==='yes'?'up':'down';const value=hidden?'Hidden':typeof p.usd==='number'?displayMoney(p.usd):null;const display=hidden?'Hidden':typeof pnl==='number'?(pnl>0?'+':pnl<0?'\u2212':'')+displayMoney(Math.abs(pnl)):null;const tone=typeof pnl==='number'&&pnl>0?'text-emerald-700 dark:text-emerald-300':typeof pnl==='number'&&pnl<0?'text-rose-700 dark:text-rose-300':'text-gray-600 dark:text-gray-300';return <li key={p.id} className="flex items-center justify-between gap-3 py-3 text-sm"><div className="flex min-w-0 items-center gap-3"><PocketPredictionAssetIcon asset={asset} size={36}/><div className="min-w-0"><p className="truncate font-medium">{name} {positionSide==='up'?'Up':'Down'}</p><p className="mt-0.5 text-xs tabular-nums text-gray-500 dark:text-gray-400">{value===null?<PocketAmountShimmer label="Updating position value" className="w-16"/>:value+' value'}</p></div></div><div className="shrink-0 text-right"><p className="text-[11px] text-gray-500 dark:text-gray-400">P&amp;L</p><p className={'mt-0.5 text-sm font-semibold tabular-nums '+tone}>{display===null?<PocketAmountShimmer label="Updating live P and L" className="w-16"/>:display}</p></div></li>})}</ul></section>}
    {side&&<PocketBottomSheet title={quote?'Review prediction':name+' '+(side==='up'?'Up':'Down')} onClose={closeEntry} onBack={quote?()=>setQuote(null):undefined}>
      {quote ? <div className="space-y-4">
        <PocketConfirmationDetails amount={'USDC '+displayUsdcUnits(quote.inputUnits)} amountIcon={<img src="/brand/usdc-circle-logo.png" alt="" aria-hidden="true" className="h-5 w-5 rounded-full object-contain grayscale contrast-200 dark:invert"/>} equivalentLoading={displayCurrency!=='USDC'&&fx.loading} rows={[
          ['Pay from','Pocket USDC on Solana'],
          ['Prediction',name+' '+(quote.side==='up'?'Up':'Down')],
          ...(typeof quote.feeLamports==='number'?[['Network fee',solCost(quote.feeLamports)] as [string,string]]:[]),
          ...(typeof quote.fundingLamports==='number'&&quote.fundingLamports>0?[['Account setup',solCost(quote.fundingLamports)] as [string,string]]:[]),
          ...(typeof quote.feeLamports==='number'&&typeof quote.fundingLamports==='number'?[['Total to pay',<span className="inline-flex items-center justify-end gap-1.5"><img src="/brand/usdc-circle-logo.png" alt="" aria-hidden="true" className="h-4 w-4 rounded-full object-contain grayscale contrast-200 dark:invert"/><span>{displayUsdcUnits(quote.inputUnits)}</span><span>+ {solCost(quote.feeLamports+quote.fundingLamports)}</span></span>] as [string,ReactNode]]:[])
        ]}/>
        {quote.needsSol?<p className="text-xs text-gray-500 dark:text-gray-400">{quote.shortfallLamports ? 'Add '+(quote.shortfallLamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})+' SOL to cover this order.' : 'Add SOL to your Solana wallet to place this prediction.'}</p>:null}
        {quote.needsSol?<PocketFundingAction asset="SOL" network="solana" address={address} flow="prediction" showHint={false} onReturn={()=>{setQuote(null);setError('')}} onCancel={()=>{}}><></></PocketFundingAction>:orderResult?<div className="space-y-3"><p role="status" className="text-center text-sm">{orderResult}</p><button className="pocket-cta-primary w-full" onClick={()=>{setOrderResult(null);closeEntry()}} disabled={orderBusy}>Done</button></div>:orderingReady?<PocketPredictionOrderAction ticker={quote.ticker} side={quote.side} inputUnits={quote.inputUnits} getAccessToken={getAccessToken!} getSolanaSession={getSolanaSession!} onBusyChange={setOrderBusy} onReview={next=>setQuote(next)} onCompleted={summary=>{window.dispatchEvent(new Event('pocket:prediction-refresh'));setPlacedOrder({title:name+' '+(quote.side==='up'?'Up':'Down')+' · '+durationLabel(Math.round((market.closesAt-market.opensAt)/60)),asset,side:quote.side,inputUnits:quote.inputUnits,txHash:summary.txHash,filledInputUnits:summary.filledInputUnits,partialFill:summary.partialFill});closeEntry()}} onFailed={msg=>setOrderResult(msg)}/>:<div className="space-y-3"><p role="status" className="text-center text-sm text-gray-500">Connect your Pocket wallet to continue.</p><button className="pocket-cta-primary w-full" onClick={closeEntry}>Done</button></div>}
      </div>:<div>
        <h3 className="mb-4 text-center text-base font-medium">{name} {side==='up'?'Up':'Down'}</h3>
        <p aria-label="Prediction amount" className="mb-5 text-center text-2xl font-semibold"><MoneyText>{'USDC '+(amount||'0.00')}</MoneyText></p>
        <PocketTransactionDetails rows={[
          ['Pay from','Pocket USDC on Solana'],
          ['Available',hidden?'Hidden':available===undefined?<PocketAmountShimmer label="Loading available balance"/>:'USDC '+available.toLocaleString(undefined,{maximumFractionDigits:6})]
        ]}/>
        <PocketAmountKeypad value={amount} decimals={6} onChange={v=>{resetPreview();setAmount(v)}}/>
        {!error&&units&&typeof available==='number'&&Number(amount)>available&&<p role="status" className="text-center text-sm">Your last Solana USDC balance is below this amount. Enter less or receive USDC on Solana.</p>}
        {error&&<p role="status" className="text-center text-sm">{error}</p>}
        <button className="pocket-cta-primary mt-3 w-full" disabled={!units||loading} onClick={()=>void preview()}>{loading&&<Loader2 className="h-4 w-4 animate-spin"/>}{loading?'Updating price':units?'Continue':'Enter amount'}</button></div>}
    </PocketBottomSheet>}
    {placedOrder&&<PocketTransactionSheet title={placedOrder.title} headerIcon={<PocketPredictionAssetIcon asset={placedOrder.asset} size={16}/>} detailsHeroIcon={<PocketPredictionAssetIcon asset={placedOrder.asset} size={56}/>} state="successful" statusLabel="Prediction placed" amountContent={<span className="flex flex-col items-center"><span className="inline-flex items-center gap-2"><img src="/brand/usdc-circle-logo.png" alt="USDC" className="h-5 w-5 rounded-full object-contain grayscale contrast-200 dark:invert"/><span>{displayUsdcUnits((placedOrder.filledInputUnits||placedOrder.inputUnits))}</span></span><PocketLocalEquivalent amount={Number((placedOrder.filledInputUnits||placedOrder.inputUnits))/1e6} asset="USDC" className="mt-1 min-h-4 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400"/></span>} detailsReceipt detailsDoneLabel="Done" detailsRows={[
      ['Paid with','USDC on Solana'],
      ...(displayCurrency==='USDC'?[]:[['Value',<PocketLocalEquivalent amount={Number((placedOrder.filledInputUnits||placedOrder.inputUnits))/1e6} asset="USDC" className="text-right text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400"/>] as [string,ReactNode]]),
      ['Network','Solana'],...(placedOrder.txHash?[['Transaction',placedOrder.txHash] as [string,string]]:[])
    ]} footer={<PocketPoweredByWorld compact/>} onDone={()=>setPlacedOrder(null)}/>}
  </section>
}
