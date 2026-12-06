import {useEffect,useRef,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketAmountShimmer from './PocketAmountShimmer'

type Point={time:number;price:number}
type Series={status:'live'|'delayed'|'unavailable'|'sources-disagree';last:Point|null;points:Point[]}
type FeedStatus=Series['status']|'loading'
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2})
const timeLabel=(time:number)=>new Date(time*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit',second:'2-digit'})
const ageLabel=(seconds:number)=>seconds<60?`${Math.max(1,Math.floor(seconds))}s ago`:`${Math.floor(seconds/60)}m ago`

export default function PocketPredictionMarketChart({asset,open,close,target,getAccessToken}:{asset:string;open:number;close:number;target:string;getAccessToken?:()=>Promise<string|null>}){
  const [points,setPoints]=useState<Point[]>([]),[last,setLast]=useState<Point|null>(null),[animatedLast,setAnimatedLast]=useState<Point|null>(null)
  const [feedStatus,setFeedStatus]=useState<FeedStatus>('loading'),[now,setNow]=useState(Date.now()/1000)
  const animationFrame=useRef<number|null>(null),animatedRef=useRef<Point|null>(null)
  useEffect(()=>{
    let stopped=false,task:AbortController|null=null,timer:ReturnType<typeof setTimeout>
    if(animationFrame.current!==null)cancelAnimationFrame(animationFrame.current)
    animatedRef.current=null;setAnimatedLast(null);setLast(null);setPoints([]);setFeedStatus('loading')
    async function update(){
      if(stopped||document.hidden||task||Date.now()/1000>=close||!getAccessToken)return
      const request=new AbortController();task=request
      const timeout=setTimeout(()=>request.abort(),9000)
      try{
        const token=await getAccessToken()
        if(!token)throw Error('Sign in again to load market prices.')
        const query=new URLSearchParams({view:'spot',asset,open:String(open),close:String(close)})
        const response=await fetch(pocketApiUrl('/api/pocket/world/preview?'+query),{signal:request.signal,cache:'no-store',headers:{authorization:'Bearer '+token}})
        if(!response.ok)throw Error('Live price request failed.')
        const series=await response.json() as Series
        if(!['live','delayed','unavailable','sources-disagree'].includes(series.status)||!Array.isArray(series.points))throw Error('Live price response was invalid.')
        if(stopped||request.signal.aborted)return
        const priceTrusted=series.status==='live'||series.status==='delayed'
        const valid=priceTrusted?series.points.filter(p=>Number.isFinite(p.time)&&p.time>=open&&p.time<close&&Number.isFinite(p.price)&&p.price>0):[]
        setPoints(valid)
        const usableLast=(series.status==='live'||series.status==='delayed')&&series.last&&Number.isFinite(series.last.time)&&Number.isFinite(series.last.price)&&series.last.price>0?series.last:null
        setLast(usableLast)
        setFeedStatus(series.status)
      }catch{if(!stopped&&!document.hidden)setFeedStatus('unavailable')}
      finally{clearTimeout(timeout);task=null;if(!stopped&&!document.hidden)timer=setTimeout(update,5000)}
    }
    function visibility(){clearTimeout(timer);if(document.hidden)task?.abort();else void update()}
    void update();document.addEventListener('visibilitychange',visibility)
    return()=>{stopped=true;task?.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility)}
  },[asset,open,close,getAccessToken])
  useEffect(()=>{
    const tick=()=>setNow(Date.now()/1000)
    tick();const timer=setInterval(tick,1000)
    return()=>clearInterval(timer)
  },[])
  useEffect(()=>{
    if(!last){animatedRef.current=null;setAnimatedLast(null);return}
    if(animationFrame.current!==null)cancelAnimationFrame(animationFrame.current)
    const from=animatedRef.current||last,to=last,start=performance.now(),duration=650
    const animate=(frameTime:number)=>{
      const progress=Math.min(1,(frameTime-start)/duration),eased=progress<.5?2*progress*progress:1-Math.pow(-2*progress+2,2)/2
      const next={time:from.time+(to.time-from.time)*eased,price:from.price+(to.price-from.price)*eased}
      animatedRef.current=next;setAnimatedLast(next)
      if(progress<1)animationFrame.current=requestAnimationFrame(animate);else animationFrame.current=null
    }
    animationFrame.current=requestAnimationFrame(animate)
    return()=>{if(animationFrame.current!==null)cancelAnimationFrame(animationFrame.current)}
  },[last?.time,last?.price])

  const match=target.match(/\$([\d,]+(?:\.\d+)?)/),strike=match?Number(match[1].replace(/,/g,'')):null
  const shown=animatedLast||last,age=shown?Math.max(0,now-shown.time):Infinity,live=Boolean(shown&&age<=15),delayed=Boolean(shown&&age<=90&&!live)
  const visiblePrice=shown&&(live||delayed)?shown:null
  const comparison=visiblePrice&&strike!==null?visiblePrice.price-strike:null
  const tone=comparison===null?'#81909b':comparison>=0?'#00a779':'#ed5972'
  const pointsInWindow=points.filter(p=>p.time<close)
  const chart=visiblePrice?[...pointsInWindow.filter(p=>p.time<visiblePrice.time),visiblePrice]:pointsInWindow
  const values=chart.map(p=>p.price),low=values.length?Math.min(...values):0,high=values.length?Math.max(...values):0,pad=values.length?Math.max((high-low)*.14,high*.0004):1
  const y=(price:number)=>8+112*(high+pad-price)/(high-low+2*pad)
  const x=(time:number)=>3+248*(time-open)/(close-open)
  const path=chart.map(p=>`${x(p.time)},${y(p.price)}`).join(' ')
  const shortTime=(time:number)=>new Date(time*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
  const priceUnavailable=feedStatus==='unavailable'||feedStatus==='sources-disagree'||(feedStatus!=='loading'&&!visiblePrice)
  const note=feedStatus==='sources-disagree'?'Price sources disagree. Price is hidden until verified.':feedStatus==='delayed'?'The last price is delayed.':feedStatus==='loading'?'Connecting to live prices.':'No verified price is available.'
  const statusLabel=feedStatus==='sources-disagree'?'Sources differ':feedStatus==='loading'?'Connecting':visiblePrice?(delayed?'Delayed':'Live'):'Price unavailable'
  return <figure className="m-0 overflow-hidden rounded-3xl border border-gray-200 bg-gradient-to-br from-white via-emerald-50/30 to-rose-50/30 p-4 shadow-sm dark:border-neutral-800 dark:from-[#101415] dark:via-[#101a17] dark:to-[#1b1216] dark:shadow-none">
    <div className="grid grid-cols-2 gap-3">
      <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">Price to beat</p><p className="mt-1 truncate text-lg font-semibold tracking-tight tabular-nums">{strike===null?'—':dollars.format(strike)}</p></div>
      <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">{feedStatus==='delayed'?'Last price':'Current price'}</p>
        <p className="mt-1 truncate text-lg font-semibold tracking-tight tabular-nums" style={{color:visiblePrice?tone:undefined}}>{visiblePrice?dollars.format(visiblePrice.price):feedStatus==='loading'?<PocketAmountShimmer/>:<span className="text-sm font-medium text-gray-500">Live price temporarily unavailable</span>}</p>
        {comparison!==null&&visiblePrice&&<p className="mt-0.5 text-xs font-semibold tabular-nums" style={{color:tone}}>{comparison>=0?'↑ +':'↓ −'}{dollars.format(Math.abs(comparison))}</p>}
      </div>
    </div>
    <div className="relative mt-4">
      {chart.length>0?<svg viewBox="0 0 320 132" role="img" aria-label={`${asset} live spot price compared with the market price to beat`} className="block h-36 w-full overflow-visible" style={{color:tone}}>
        <defs><linearGradient id="prediction-chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={tone} stopOpacity=".18"/><stop offset="100%" stopColor={tone} stopOpacity="0"/></linearGradient></defs>
        {[high,(high+low)/2,low].filter((v,i,allValues)=>allValues.indexOf(v)===i).map(v=><g key={v}><line x1="3" x2="252" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".14"/><text x="318" y={y(v)+3} textAnchor="end" fill="currentColor" className="fill-gray-500 text-[8px] dark:fill-gray-400">{dollars.format(v)}</text></g>)}
        {strike!==null&&<line x1="3" x2="252" y1={y(strike)} y2={y(strike)} stroke="#81909b" strokeDasharray="4 4" opacity=".75"/>}
        <polygon points={`3,132 ${path} 251,132`} fill="url(#prediction-chart-fill)"/>
        {chart.length>1&&<polyline points={path} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>}
        {visiblePrice&&<><circle cx={x(visiblePrice.time)} cy={y(visiblePrice.price)} r="8" fill={tone} opacity=".18"/><circle cx={x(visiblePrice.time)} cy={y(visiblePrice.price)} r="4" fill={tone}/></>}
      </svg>:feedStatus==='loading'?<div role="status" aria-label="Loading price chart" aria-busy="true" className="relative h-36 overflow-hidden rounded-2xl bg-gray-50/70 px-3 py-4 dark:bg-white/[0.025]"><span className="sr-only">Loading price chart</span><div aria-hidden="true" className="flex h-full flex-col justify-between"><span className="h-px w-full bg-gray-300/60 dark:bg-white/[0.08]"/><span className="h-px w-full bg-gray-300/60 dark:bg-white/[0.08]"/><span className="h-px w-full bg-gray-300/60 dark:bg-white/[0.08]"/><svg viewBox="0 0 280 88" preserveAspectRatio="none" className="absolute inset-3 h-[calc(100%-1.5rem)] w-[calc(100%-1.5rem)]"><polyline points="0,57 32,45 58,53 87,34 115,41 142,27 169,38 194,21 221,32 246,16 280,24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-gray-400/50 dark:text-gray-500/50"/></svg></div><span aria-hidden="true" className="pocket-shimmer pointer-events-none absolute inset-0 rounded-2xl bg-gray-200/15 dark:bg-white/[0.025]"/></div>:<div role="status" className="grid h-36 place-items-center rounded-2xl bg-gray-50/70 px-5 text-center text-sm text-gray-500 dark:bg-white/[0.025] dark:text-gray-400">{note}</div>}
    </div>
    <div className="flex justify-between pr-10 text-xs tabular-nums text-gray-500 dark:text-gray-400"><span>{shortTime(open)}</span><span>{shortTime((open+close)/2)}</span><span>{shortTime(close)}</span></div>
    <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-400"><span className="inline-flex items-center gap-1.5"><span className={'h-1.5 w-1.5 rounded-full '+(live?'bg-emerald-500':delayed?'bg-amber-500':'bg-gray-400')}/>{asset}/USD · {statusLabel}</span><span>{visiblePrice?'As of '+timeLabel(visiblePrice.time)+(delayed?' · '+ageLabel(age):''):priceUnavailable?note:'Waiting for a verified price.'}</span></figcaption>
  </figure>
}
