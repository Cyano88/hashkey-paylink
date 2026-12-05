import {useEffect, useRef, useState} from 'react'
import type {PredictionRow} from '../hooks/usePocketPredictionValue'
import {outcomeCents} from './PocketMarketCards'
import PocketBitcoinPriceChart from './PocketBitcoinPriceChart'
import PocketAmountKeypad from './PocketAmountKeypad'
import PocketAmountShimmer from './PocketAmountShimmer'
import {MoneyText} from '../../components/MoneyText'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketBottomSheet from './PocketBottomSheet'
import PocketFundingAction from './PocketFundingAction'
import PocketPredictionOrderAction from './PocketPredictionOrderAction'
import type {SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'

import PocketConfirmationDetails from './PocketConfirmationDetails'
import {ChevronRight,Loader2} from './PocketIcons'

export class MarketExpiredError extends Error {}

type Observation = {ts:number;percentage:number}
export type BitcoinMarket = {ticker:string;title:string;target:string;opensAt:number;yesAsk?:string|null;noAsk?:string|null;points:Observation[];rules:string;closesAt:number}
type Quote = {needsSol?:boolean;feeLamports?:number|null;fundingLamports?:number|null;ticker:string;side:'up'|'down';inputUnits:string;outcomeUnits:string;minimumOutcomeUnits:string;closesAt:number}
type Query = {ticker:string;side:'up'|'down';units:string}

const solCost=(lamports:number)=>'SOL '+(lamports/1e9).toLocaleString('en-US',{maximumFractionDigits:9})
const displayUnits=(units:string)=>new Intl.NumberFormat(undefined,{maximumFractionDigits:6}).format(Number(BigInt(units))/1e6)
function amountUnits(amount:string) {
  if (!/^\d{1,9}(?:\.\d{0,6})?$/.test(amount)) return ''
  const [whole,fraction='']=amount.split('.')
  const units=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'))
  return units>0n?String(units):''
}

const marketTime=(ts:number)=>new Date(ts*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
function MarketCountdown({close}:{close:number}){
  const remaining=()=>Math.max(0,Math.ceil(close-Date.now()/1000))
  const [seconds,setSeconds]=useState(remaining)
  useEffect(()=>{
    let timer:ReturnType<typeof setInterval>
    const tick=()=>setSeconds(remaining())
    const sync=()=>{clearInterval(timer);tick();if(!document.hidden)timer=setInterval(tick,250)}
    sync();document.addEventListener('visibilitychange',sync)
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync)}
  },[close])
  return <span role="timer" aria-label="Time remaining" className="text-xl font-semibold tabular-nums text-[#008858] dark:text-[#00df91]">{String(Math.floor(seconds/60)).padStart(2,'0')}:{String(seconds%60).padStart(2,'0')}</span>
}
export default function PocketBitcoinPrediction({read,available,address,asset,name,positions,hidden,onExpire,getAccessToken,getSolanaSession}:{positions?:PredictionRow[];hidden:boolean;onExpire:()=>void;address:string;asset:string;name:string;available?:number;getAccessToken?:()=>Promise<string|null>;getSolanaSession?:()=>Promise<SolanaEmailSession>;read:(query:Query|null,signal:AbortSignal)=>Promise<unknown>}) {
  const [market,setMarket]=useState<BitcoinMarket|null>(null)
  const [side,setSide]=useState<'up'|'down'|null>(null)
  const [showRules,setShowRules]=useState(false)
  const [amount,setAmount]=useState('')
  const [quote,setQuote]=useState<Quote|null>(null)
  const [error,setError]=useState(''), [loading,setLoading]=useState(false), [revision,reload]=useState(0)
  const [marketError,setMarketError]=useState(false)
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
        setMarket(m);setMarketError(false);failures=0
        timer=setTimeout(load,15000)
      }catch(cause){
        if(request.signal.aborted)return
        if(cause instanceof MarketExpiredError){onExpire();return}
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
    const expire=()=>{if(Date.now()>=market.closesAt*1000){controller.current?.abort();setMarket(null);setSide(null);setQuote(null);setError('');setAmount('');setLoading(false);onExpire()}}
    const timer=setTimeout(expire,Math.max(0,market.closesAt*1000-Date.now())+20)
    document.addEventListener('visibilitychange',expire)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',expire)}
  },[market])
  function resetPreview(){
    controller.current?.abort();setLoading(false);setQuote(null);setError('')
  }
  async function preview(){
    if(!market||!side||!units||loading)return
    if(market.closesAt*1000<=Date.now()){onExpire();return}
    resetPreview()
    const request=new AbortController();controller.current=request;setLoading(true)
    try{
      const q=await read({ticker:market.ticker,side,units},request.signal) as Quote
      if(q.ticker!==market.ticker||q.side!==side||q.inputUnits!==units||q.closesAt*1000<=Date.now()||!/^\d+$/.test(q.outcomeUnits)||!/^\d+$/.test(q.minimumOutcomeUnits))throw Error()
      if(!request.signal.aborted)setQuote(q)
    }catch(cause){
      if(request.signal.aborted)return
      if(cause instanceof MarketExpiredError||Date.now()>=market.closesAt*1000){onExpire();return}
      setError('Could not get a current price. Try again.')
    }
    finally{if(!request.signal.aborted)setLoading(false)}
  }
  const [orderBusy,setOrderBusy]=useState(false)
  const [orderResult,setOrderResult]=useState<string|null>(null)
  const orderingReady=Boolean(address&&getAccessToken&&getSolanaSession)
  if(!market)return marketError?<div role="status">This market is temporarily unavailable.<button className="pocket-cta-primary mt-4 w-full" onClick={()=>reload(n=>n+1)}>Refresh market</button></div>:<PocketAmountShimmer label="Loading market"/>
  const held=positions?.filter(p=>p.ticker===market.ticker&&Number(p.size)>0)??[]
  function closeEntry(){resetPreview();setSide(null);setAmount('')}
  return <section className="flex min-h-0 flex-1 flex-col gap-5 text-gray-950 dark:text-white">
    <div className="flex items-center justify-between gap-3">
      <div><h2 className="text-xl font-semibold tracking-tight">{name} <span className="text-gray-500">&middot;</span> {Math.round((market.closesAt-market.opensAt)/60)} min</h2>
      <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{marketTime(market.opensAt)} &ndash; {marketTime(market.closesAt)}</p></div>
      <MarketCountdown key={market.ticker} close={market.closesAt}/>
    </div>
    <PocketBitcoinPriceChart key={market.ticker} asset={asset} open={market.opensAt} close={market.closesAt} target={market.target}/>
    <button aria-expanded={showRules} onClick={()=>setShowRules(!showRules)} className="flex min-h-12 items-center justify-between border-t border-gray-200 text-sm font-semibold dark:border-neutral-800">Market rules<ChevronRight className={'h-4 w-4 '+(showRules?'rotate-90':'')}/></button>
    {showRules&&<p className="text-sm leading-relaxed">{market.rules} The chart shows the Coinbase spot price. World settles using Chainlink.</p>}
    <div className="mt-auto grid grid-cols-2 gap-3">{(['up','down'] as const).map(value=><button key={value} className={'min-h-12 rounded-2xl font-semibold '+(value==='up'?'bg-[#00df91] text-[#062319]':'bg-[#ff506d] text-[#24070e]')} onClick={()=>{resetPreview();setSide(value)}}>{value==='up'?'Up':'Down'}{' '+outcomeCents(value==='up'?market.yesAsk:market.noAsk)}</button>)}</div>
    {held.length>0&&<section aria-label="Your position" className="space-y-2 border-t border-gray-200 pt-3 dark:border-neutral-800"><h3 className="text-sm font-semibold">Your position</h3>{held.map(p=><div key={p.id} className="flex justify-between text-sm"><span>{p.side==='yes'?'Up':'Down'}</span><strong className="tabular-nums">{hidden?'Hidden':p.usd===null?'Value unavailable':p.usd.toLocaleString('en-US',{style:'currency',currency:'USD'})}</strong></div>)}</section>}
    {side&&<PocketBottomSheet title={quote?'Prediction preview':name+' '+(side==='up'?'Up':'Down')} onClose={closeEntry} onBack={quote?()=>setQuote(null):undefined}>
      {quote ? <div className="space-y-4">
        <PocketConfirmationDetails amount={'USDC '+displayUnits(quote.inputUnits)} rows={[
          ['Pay from','Pocket USDC on Solana'],
          ['Prediction',name+' '+(quote.side==='up'?'Up':'Down')],
          ['Estimated payout if you win',displayUnits(quote.outcomeUnits)+' CASH'],
          ['Payout if you lose','0 CASH'],
          ...(typeof quote.feeLamports==='number'?[['Network fee',solCost(quote.feeLamports)] as [string,string]]:[]),
          ...(typeof quote.fundingLamports==='number'&&quote.fundingLamports>0?[['Outcome account funding',solCost(quote.fundingLamports)] as [string,string]]:[]),
          ...(typeof quote.feeLamports==='number'&&typeof quote.fundingLamports==='number'?[['Total to pay','USDC '+displayUnits(quote.inputUnits)+' + '+solCost(quote.feeLamports+quote.fundingLamports)] as [string,string]]:[])
        ]}/>
        <p className="text-xs text-gray-500 dark:text-gray-400">Your potential payout includes your stake.{quote.needsSol?' Add SOL to your Solana wallet to cover this order.':typeof quote.fundingLamports!=='number'?' Total cost is unavailable for this preview.':''}</p>
        {quote.needsSol?<PocketFundingAction asset="SOL" network="solana" address={address} flow="prediction" showHint={false} onReturn={()=>{setQuote(null);setError('')}} onCancel={()=>{}}><></></PocketFundingAction>:orderResult?<div className="space-y-3"><p role="status" className="text-center text-sm">{orderResult}</p><button className="pocket-cta-primary w-full" onClick={()=>{setOrderResult(null);closeEntry()}} disabled={orderBusy}>Done</button></div>:orderingReady?<PocketPredictionOrderAction ticker={quote.ticker} side={quote.side} inputUnits={quote.inputUnits} getAccessToken={getAccessToken!} getSolanaSession={getSolanaSession!} onBusyChange={setOrderBusy} onReview={next=>setQuote(next)} onCompleted={r=>setOrderResult('Order submitted'+(r.txHash?' · '+r.txHash.slice(0,8)+'…':''))} onFailed={msg=>setOrderResult(msg)}/>:<div className="space-y-3"><p role="status" className="text-center text-sm text-gray-500">Connect your Solana wallet to continue.</p><button className="pocket-cta-primary w-full" onClick={closeEntry}>Done</button></div>}
      </div>:<div>
        <h3 className="mb-4 text-center text-base font-medium">{name} {side==='up'?'Up':'Down'}</h3>
        <p aria-label="Prediction amount" className="mb-5 text-center text-2xl font-semibold"><MoneyText>{'USDC '+(amount||'0.00')}</MoneyText></p>
        <PocketTransactionDetails rows={[
          ['Pay from','Pocket USDC on Solana'],
          ['Available',available===undefined?<PocketAmountShimmer label="Loading available balance"/>:'USDC '+available.toLocaleString(undefined,{maximumFractionDigits:6})]
        ]}/>
        <PocketAmountKeypad value={amount} decimals={6} onChange={v=>{resetPreview();setAmount(v)}}/>
        {error&&<p role="status" className="text-center text-sm">{error}</p>}
        <button className="pocket-cta-primary mt-3 w-full" disabled={!units||loading} onClick={()=>void preview()}>{loading&&<Loader2 className="h-4 w-4 animate-spin"/>}{loading?'Updating price':'Preview prediction'}</button></div>}
    </PocketBottomSheet>}
  </section>
}
