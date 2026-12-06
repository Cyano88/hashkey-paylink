import {useEffect,useRef,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketAmountShimmer from './PocketAmountShimmer'
import {PocketPredictionChartSkeleton} from './PocketPredictionLoading'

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
        const valid=priceTrusted?series.points.filter(p=>Number.isFinite(p.time)&&p.time>=Math.max(0,open-60)&&p.time<close&&Number.isFinite(p.price)&&p.price>0):[]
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

  const match=String(target??'').match(/\$([\d,]+(?:\.\d+)?)/),parsedStrike=match?Number(match[1].replace(/,/g,'')):NaN,strike=Number.isFinite(parsedStrike)&&parsedStrike>0?parsedStrike:null
  const shown=animatedLast||last,age=shown?Math.max(0,now-shown.time):Infinity,live=Boolean(shown&&age<=15),delayed=Boolean(shown&&age<=90&&!live)
  const visiblePrice=shown&&(live||delayed)?shown:null
  const comparison=visiblePrice&&strike!==null?visiblePrice.price-strike:null
  const tone=comparison===null?'#81909b':comparison>=0?'#00a779':'#ed5972'
  const windowStart=Math.max(0,open-60)
  const pointsInWindow=points.filter(p=>p.time>=windowStart&&p.time<close)
  const plotStart=pointsInWindow[0]?.time??windowStart
  const chart=visiblePrice?[...pointsInWindow.filter(p=>p.time<visiblePrice.time),visiblePrice]:pointsInWindow
  const values=chart.map(p=>p.price),center=strike??(values[0]||0),band=center*(close-open<=300?.00025:close-open<=900?.0005:close-open<=3600?.001:.002)
  const low=values.length?Math.min(...values,Math.max(0,center-band)):0,high=values.length?Math.max(...values,center+band):0,pad=values.length?Math.max((high-low)*.04,high*.0001):1
  const y=(price:number)=>8+112*(high+pad-price)/(high-low+2*pad)
  const x=(time:number)=>3+248*Math.max(0,Math.min(1,(time-plotStart)/(close-plotStart)))
  const path=chart.map(p=>`${x(p.time)},${y(p.price)}`).join(' ')
  const shortTime=(time:number)=>new Date(time*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
  const priceUnavailable=feedStatus==='unavailable'||feedStatus==='sources-disagree'||(feedStatus!=='loading'&&!visiblePrice)
  const note=feedStatus==='sources-disagree'?'Price sources disagree. Price is hidden until verified.':feedStatus==='delayed'?'The last price is delayed.':feedStatus==='loading'?'Connecting to live prices.':'No verified price is available.'
  const statusLabel=feedStatus==='sources-disagree'?'Sources differ':feedStatus==='loading'?'Connecting':visiblePrice?(delayed?'Delayed':'Live'):'Price unavailable'
  return <figure className="m-0 overflow-hidden rounded-3xl border border-gray-200 bg-gradient-to-br from-white via-emerald-50/30 to-rose-50/30 p-4 shadow-sm dark:border-neutral-800 dark:from-[#101415] dark:via-[#101a17] dark:to-[#1b1216] dark:shadow-none">
    <div className="grid grid-cols-2 gap-3">
      <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">Price to beat</p><p className="mt-1 flex min-h-7 items-center truncate text-lg font-semibold tracking-tight tabular-nums">{strike===null?<PocketAmountShimmer label="Loading price to beat" className="w-24"/>:dollars.format(strike)}</p></div>
      <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">{feedStatus==='delayed'?'Last price':'Now'}</p>
        <p className="mt-1 truncate text-lg font-semibold tracking-tight tabular-nums" style={{color:visiblePrice?tone:undefined}}>{visiblePrice?dollars.format(visiblePrice.price):feedStatus==='loading'?<PocketAmountShimmer/>:<span className="text-sm font-medium text-gray-500">Live price temporarily unavailable</span>}</p>
        {comparison!==null&&visiblePrice&&<p className="mt-0.5 text-xs font-semibold tabular-nums" style={{color:tone}}>{comparison>=0?'↑ +':'↓ −'}{dollars.format(Math.abs(comparison))}</p>}
      </div>
    </div>
    <div className="relative mt-4">
      {chart.length>0?<svg viewBox="0 0 320 132" role="img" aria-label={`${asset} live spot price compared with the market price to beat`} className="block h-36 w-full overflow-visible" style={{color:tone}}>
        {strike!==null&&<><line x1="3" x2="252" y1={y(strike)} y2={y(strike)} stroke="#81909b" strokeDasharray="4 4" opacity=".8"/><text x="7" y={Math.min(126,y(strike)+11)} fill="#9aa4ad" fontSize="8" fontWeight="500">Price to beat · {dollars.format(strike)}</text></>}
        {chart.length>1&&<polyline points={path} fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>}
        {visiblePrice&&(()=>{const px=x(visiblePrice.time),py=y(visiblePrice.price),bx=Math.min(254,Math.max(5,px+7)),by=Math.max(8,Math.min(106,py-10));return <g><circle cx={px} cy={py} r="8" fill={tone} opacity=".18"/><circle cx={px} cy={py} r="4" fill={tone}/><line x1={px+3} x2={bx} y1={py} y2={by+9} stroke={tone} strokeWidth="1.5"/><rect x={bx} y={by} width="64" height="18" rx="9" fill={tone}/><text x={bx+32} y={by+12.3} textAnchor="middle" fill="#fff" fontSize="8.5" fontWeight="700">{dollars.format(visiblePrice.price)}</text></g>})()}
      </svg>:feedStatus==='loading'?<PocketPredictionChartSkeleton/>:<div role="status" className="grid h-36 place-items-center rounded-2xl bg-gray-50/70 px-5 text-center text-sm text-gray-500 dark:bg-white/[0.025] dark:text-gray-400">{note}</div>}
    </div>
    <div className="flex justify-between pr-10 text-xs tabular-nums text-gray-500 dark:text-gray-400"><span>{shortTime(plotStart)}</span><span>{shortTime((plotStart+close)/2)}</span><span>{shortTime(close)}</span></div>
    <figcaption className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-400"><span className="inline-flex items-center gap-1.5"><span className={'h-1.5 w-1.5 rounded-full '+(live?'bg-emerald-500':delayed?'bg-amber-500':'bg-gray-400')}/>{asset}/USD · {statusLabel}</span><span>{visiblePrice?'As of '+timeLabel(visiblePrice.time)+(delayed?' · '+ageLabel(age):''):priceUnavailable?note:'Waiting for a verified price.'}</span></figcaption>
  </figure>
}
