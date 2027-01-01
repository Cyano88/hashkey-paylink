import {isBaseShare} from '../lib/pocketBaseShares'
import {stockChangeTone,stockChangeAmount,stockChangePercent} from '../lib/pocketStockChange'
import {createPortal} from 'react-dom'
import {useState,type ReactNode} from 'react'
import usePocketStockHistory,{STOCK_CHART_RANGES,type StockChartRange} from '../hooks/usePocketStockHistory'
import {formatPocketFiatAmount} from '../lib/pocketDisplayCurrency'
import PocketFlowHeader from './PocketFlowHeader'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketStockPnl from './PocketStockPnl'
import type {StockQuote} from '../hooks/usePocketStockQuotes'

type Props={priceLoading?:boolean;pnlLoading?:boolean;asset:{name:string;symbol:string;address:string;icon:string};quote?:StockQuote;quantity:ReactNode;value:ReactNode;canSell:boolean;pnl:{usd:number;percent:number;partial?:boolean}|null;showLocalValue?:boolean;localValue?:(usd:number)=>ReactNode;onBack:()=>void;onTrade?:(mode:'buy'|'sell')=>void}
const money=(n:number)=>formatPocketFiatAmount(n,'USD')
const date=(time:number,range:StockChartRange)=>new Date(time).toLocaleString(undefined,range==='1D'?{hour:'2-digit',minute:'2-digit'}:{month:'short',day:'numeric',year:'numeric'})
export default function PocketStockDetail({asset,quote,quantity,value,canSell,pnl,priceLoading=false,pnlLoading=false,localValue,showLocalValue=!!localValue,onBack,onTrade}:Props){
 const [range,setRange]=useState<StockChartRange>('1D'),[cursor,setCursor]=useState<number|null>(null),[iconFailed,setIconFailed]=useState(false)
 const {history,busy,error,retry}=usePocketStockHistory(asset.address,range)
 const saved=history?.points||[],tail=saved.at(-1)
 const points=tail&&history&&Date.now()-history.fetchedAt<300_000&&quote&&quote.fetchedAt>tail.time&&Date.now()-quote.fetchedAt<60_000?[...saved,{time:quote.fetchedAt,usd:quote.usd}]:saved
 const first=points[0],last=points.at(-1)
 const inspected=cursor===null?undefined:points[Math.min(cursor,points.length-1)]
 const daily=range==='1D'&&cursor===null&&quote?.change!=null&&Number.isFinite(quote.change)&&quote.change>-100
 const price=inspected?.usd??(daily?quote?.usd:undefined)??last?.usd??quote?.usd
 // Return belongs to this chart's endpoints, not the owner's cost basis or another timeframe.
 const end=inspected??last,change=daily?quote!.usd-quote!.usd/(1+quote!.change!/100):first&&end?end.usd-first.usd:null
 const percent=daily?quote!.change:first&&change!==null?change/first.usd*100:null
 const color=stockChangeTone(change)
 const low=Math.min(...points.map(p=>p.usd)),high=Math.max(...points.map(p=>p.usd)),span=high-low||Math.max(high*.01,1)
 const x=(time:number)=>8+(time-(first?.time||0))/Math.max(1,(last?.time||0)-(first?.time||0))*304
 const y=(usd:number)=>172-(usd-low)/span*144
 const line=points.map((p,i)=>(i?'L':'M')+x(p.time).toFixed(2)+','+y(p.usd).toFixed(2)).join(' ')
 const inspect=(clientX:number,element:HTMLElement)=>{
  const bounds=element.getBoundingClientRect(),target=(clientX-bounds.left)/bounds.width*320
  let nearest=0
  for(let i=1;i<points.length;i++)if(Math.abs(x(points[i].time)-target)<Math.abs(x(points[nearest].time)-target))nearest=i
  setCursor(nearest)
 }
 return <div className="space-y-6 pb-24 text-gray-950 dark:text-white" data-stock-detail>
  <PocketFlowHeader title={asset.name} centered onBack={onBack}/>
  <section aria-label="Stock price" className="pt-2">
   <div className="flex items-center gap-3"><span className="flex h-11 w-11 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-xs font-semibold dark:bg-white/10">{iconFailed?asset.symbol.slice(0,3):<img src={asset.icon} alt="" className="h-full w-full object-contain" onError={()=>setIconFailed(true)}/>}</span><div><p className="text-sm font-semibold">{asset.symbol}</p><p className="text-xs text-gray-500 dark:text-gray-400">Tokenized stock</p></div></div>
   <p className="mt-5 text-3xl font-semibold tracking-tight tabular-nums">{price!==undefined?money(price):busy||priceLoading?<PocketAmountShimmer label="Loading stock price"/>:<span className="text-sm text-gray-500 dark:text-gray-400">Price unavailable</span>}</p>
   {showLocalValue&&<div data-stock-local-value className="mt-1 min-h-5 text-xs text-gray-500 dark:text-gray-400">{price!==undefined&&localValue?<>≈ {localValue(price)}</>:null}</div>}
   <div className={'mt-1 min-h-5 text-xs font-medium tabular-nums '+color} aria-label="Selected period price change">{change!==null&&percent!==null?<>{stockChangeAmount(change)} ({stockChangePercent(percent)}) <span className="font-normal text-gray-500 dark:text-gray-400">{inspected?date(inspected.time,range):range==='ALL'?'Available history':range}</span></>:null}</div>
  </section>
  <section aria-label="Price history" className="space-y-2">
   <div className={'relative h-[200px] '+color}>
    {points.length>=2?<div role="slider" tabIndex={0} aria-label="Explore stock price history" aria-valuemin={0} aria-valuemax={points.length-1} aria-valuenow={cursor??points.length-1} aria-valuetext={end?money(end.usd)+' on '+date(end.time,range):''} className="h-full w-full outline-offset-4" style={{touchAction:'pan-y'}} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);inspect(e.clientX,e.currentTarget)}} onPointerMove={e=>{if(e.buttons||e.pointerType==='mouse')inspect(e.clientX,e.currentTarget)}} onPointerUp={()=>setCursor(null)} onPointerCancel={()=>setCursor(null)} onPointerLeave={()=>setCursor(null)} onBlur={()=>setCursor(null)} onKeyDown={e=>{if(['ArrowLeft','ArrowRight','Home','End','Escape'].includes(e.key)){e.preventDefault();setCursor(e.key==='Escape'?null:e.key==='Home'?0:e.key==='End'?points.length-1:Math.max(0,Math.min(points.length-1,(cursor??points.length-1)+(e.key==='ArrowLeft'?-1:1))))}}}>
     <svg viewBox="0 0 320 200" preserveAspectRatio="none" className="h-full w-full" aria-hidden="true"><path d={line} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round"/>{inspected&&<><line x1={x(inspected.time)} x2={x(inspected.time)} y1="12" y2="188" stroke="currentColor" strokeOpacity=".25"/><circle cx={x(inspected.time)} cy={y(inspected.usd)} r="4" fill="currentColor"/></>}</svg>
    </div>:<div role="status" className="flex h-full items-center justify-center text-center text-xs text-gray-500 dark:text-gray-400">{busy?<span className="h-px w-3/4 animate-pulse bg-gray-300 dark:bg-gray-700" aria-label="Loading price history"/>:<div><p>{error?'Price history is temporarily unavailable.':'Price history is not available yet.'}</p>{error&&<button type="button" onClick={retry} className="mt-2 min-h-11 underline">Try again</button>}</div>}</div>}
   </div>
   <div className="flex min-h-4 justify-between text-[10px] text-gray-500 dark:text-gray-400">{first&&last&&<><span>{date(first.time,range)}</span><span>{date(last.time,range)}</span></>}</div>
   <div className="grid grid-cols-6 gap-1" role="group" aria-label="Chart period">{STOCK_CHART_RANGES.map(r=><button key={r} type="button" aria-pressed={range===r} onClick={()=>{setCursor(null);setRange(r)}} className={'min-h-11 rounded-full text-xs font-medium '+(range===r?'bg-gray-950 text-white dark:bg-white dark:text-black':'text-gray-500 dark:text-gray-400')}>{r==='ALL'?'All':r}</button>)}</div>
  </section>
  <section aria-label="Your investment"><h2 className="mb-3 text-base font-semibold">Your investment</h2><PocketTransactionDetails rows={[["Your shares",quantity],["Investment value",<><span className="block">{value}</span><span className="block min-h-5"><PocketStockPnl compact value={pnl} loading={pnlLoading}/></span></>]]}/></section>
  <details className="text-xs text-gray-500 dark:text-gray-400"><summary className="cursor-pointer py-3 text-base font-semibold text-gray-950 dark:text-white">Asset details</summary><div className="space-y-3 pb-4"><p>{asset.name} tokenized stock on {isBaseShare(asset.address)?'Base':'X Layer'}.</p><p>Chart shows this token’s USD price. 1D and 5D cover the past 24 hours and 5 calendar days. Longer ranges show the history available.</p><p>Chart prices are indicative. Review your executable price before confirming a trade.</p><a className="inline-flex min-h-11 items-center underline" href={(isBaseShare(asset.address)?'https://basescan.org/token/':'https://www.oklink.com/x-layer/evm/token/')+asset.address} target="_blank" rel="noopener noreferrer">View asset contract</a></div></details>
  {onTrade&&createPortal(<div className="fixed inset-x-0 bottom-0 z-20 text-gray-950 dark:text-white border-t border-gray-100 bg-[#F5F5F7] px-4 pt-3 dark:border-[#262626] dark:bg-black" style={{paddingBottom:'max(16px, var(--pocket-safe-bottom))'}}><div className="mx-auto grid max-w-[430px] gap-3 grid-flow-col auto-cols-fr">{canSell&&<button type="button" className="pocket-cta-secondary w-full" onClick={()=>onTrade('sell')}>Sell</button>}<button type="button" className="pocket-cta-primary w-full" onClick={()=>onTrade('buy')}>Buy</button></div></div>,document.body)}
 </div>
}
