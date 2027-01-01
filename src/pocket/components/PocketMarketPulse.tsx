import {stockChangePercent} from '../lib/pocketStockChange'
import {createPortal} from 'react-dom'
import {useEffect,useState,useRef} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import PocketAmountShimmer from './PocketAmountShimmer'
import {ChevronRight} from './PocketIcons'

type Point=[number,number]
type Pulse={asset:string;time:number;price:number;typical:number|null;volatility:'Low'|'Moderate'|'High'|null;five:number|null;hourly:number|null;daily:number|null;volume:number|null;volumeChange:number|null;prices:Point[];week:Point[]}
const validPoints=(points:unknown):points is Point[]=>Array.isArray(points)&&points.length<=500&&points.every((p,i)=>Array.isArray(p)&&Number.isSafeInteger(p[0])&&Number.isFinite(p[1])&&p[1]>0&&(!i||points[i-1][0]<p[0]))
const fresh=(time:number)=>Number.isSafeInteger(time)&&Date.now()-time<=600000&&time<=Date.now()+60000

type LiveQuote={asset:string;time:number;price:number;daily?:number}
function usePulseStream(asset:string,getToken:()=>Promise<string|null>){
  const [ticks,setTicks]=useState<LiveQuote[]>([])
  const [live,setLive]=useState(false)
  useEffect(()=>{
    setTicks([]);setLive(false)
    if(!asset)return
    let stopped=false,request:AbortController|undefined,delay=2000,last=0
    let reconnect:ReturnType<typeof setTimeout>,expiry:ReturnType<typeof setTimeout>
    function disconnect(){
      clearTimeout(reconnect);clearTimeout(expiry)
      request?.abort();request=undefined
      if(!stopped)setLive(false)
    }
    async function open(){
      if(stopped||document.hidden||request)return
      const controller=new AbortController()
      request=controller
      const timeout=setTimeout(()=>controller.abort(),26500)
      let next=1200
      try{
        const token=await getToken()
        if(!token||controller.signal.aborted)throw Error()
        const url=pocketApiUrl('/api/pocket/world/preview?view=pulse-next&asset='+encodeURIComponent(asset)+'&after='+last)
        const response=await fetch(url,{signal:controller.signal,headers:{authorization:'Bearer '+token},cache:'no-store'})
        if(!response.ok){
          if([401,403,429].includes(response.status))delay=60000
          throw Error()
        }
        const {quote:q}=await response.json()
        if(controller.signal.aborted||stopped)return
        if(q===null){delay=2000;return}
        if(q?.asset!==asset||!Number.isSafeInteger(q.time)||q.time<=last||q.time>Date.now()+5000||Date.now()-q.time>=45000||
          !Number.isFinite(q.price)||q.price<=0||(q.daily!==undefined&&!Number.isFinite(q.daily)))throw Error()
        last=q.time;delay=2000
        setTicks(old=>[...old.filter(t=>t.time>q.time-300000),q].slice(-60))
        setLive(q.source!=='snapshot')
        clearTimeout(expiry)
        expiry=setTimeout(()=>setLive(false),Math.max(0,q.time+45000-Date.now()))
      }catch{
        if(request!==controller)return
        setLive(false)
        next=delay
        delay=Math.min(60000,delay*2)
      }finally{
        clearTimeout(timeout)
        if(request===controller){
          request=undefined
          if(!stopped&&!document.hidden)reconnect=setTimeout(open,next)
        }
      }
    }
    const visible=()=>{if(document.hidden)disconnect();else void open()}
    void open()
    document.addEventListener('visibilitychange',visible)
    return ()=>{stopped=true;disconnect();document.removeEventListener('visibilitychange',visible)}
  },[asset,getToken])
  return {ticks,live}
}
const swingLabel=(level:string)=>level==='High'?'Larger than usual':level==='Low'?'Smaller than usual':'Typical'
function combinePulse(history:Pulse,ticks:LiveQuote[]){
  const extra=ticks.filter(t=>t.asset===history.asset&&t.time>history.time&&Date.now()-t.time<600000)
  if(!extra.length)return history
  const tick=extra[extra.length-1]
  const tail=extra.map((q):Point=>[q.time,q.price])
  const prices=[...history.prices,...tail]
  const movement=(windowMs:number,tolerance:number)=>{
    const start=tick.time-windowMs
    const [time,base]=prices.reduce((best,p)=>Math.abs(p[0]-start)<Math.abs(best[0]-start)?p:best)
    return Math.abs(time-start)<=tolerance?(tick.price/base-1)*100:null
  }
  return {...history,time:tick.time,price:tick.price,prices,week:history.week.length?[...history.week,...tail]:[],
    five:movement(300000,60000),hourly:movement(3600000,180000),daily:tick.daily??movement(86400000,360000)}
}
export function useMarketPulse(asset:string,getToken:()=>Promise<string|null>,watch=false){
  const stream=usePulseStream(watch&&asset!=='ANT'&&asset!=='NVDA'?asset:'',getToken)
  const [result,setResult]=useState<{asset:string,data?:Pulse}>()
  const [attempt,retry]=useState(0)
  useEffect(()=>{
    if(!asset)return
    let stopped=false,pending=false,timer:ReturnType<typeof setTimeout>
    const controller=new AbortController()
    const refresh=async()=>{
      if(stopped||pending||document.hidden)return
      pending=true
      clearTimeout(timer)
      const request=new AbortController()
      const abort=()=>request.abort()
      controller.signal.addEventListener('abort',abort)
      const timeout=setTimeout(abort,9000)
      try{
        const token=await getToken()
        if(!token||request.signal.aborted)throw Error()
        const response=await fetch(pocketApiUrl('/api/pocket/world/preview?view=pulse&asset='+encodeURIComponent(asset)),{
          headers:{authorization:'Bearer '+token},cache:'no-store',signal:request.signal
        })
        if(!response.ok)throw Error()
        const d=await response.json()
        if(d?.asset!==asset||((asset==='ANT'||asset==='NVDA')&&d.instrument!=='tokenized-stock')||d.source!=='CoinGecko'||!fresh(d.time)||!Number.isFinite(d.price)||d.price<=0||
          !validPoints(d.prices)||d.prices.length<2||!validPoints(d.week)||
          ![null,'Low','Moderate','High'].includes(d.volatility)||
          ![d.five,d.hourly,d.daily,d.volume,d.volumeChange,d.typical].every(v=>v===null||Number.isFinite(v)))throw Error()
        if(!stopped)setResult({asset,data:d})
      }catch{
        if(!stopped)setResult(prev=>prev?.asset===asset&&prev.data&&fresh(prev.data.time)?prev:{asset})
      }finally{
        clearTimeout(timeout)
        controller.signal.removeEventListener('abort',abort)
        pending=false
        if(!stopped)timer=setTimeout(refresh,61000)
      }
    }
    const visible=()=>{if(!document.hidden)void refresh()}
    document.addEventListener('visibilitychange',visible)
    void refresh()
    return ()=>{stopped=true;controller.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visible)}
  },[asset,getToken,attempt])
  const history=result?.asset===asset&&result.data&&fresh(result.data.time)?result.data:undefined
  const data=history&&combinePulse(history,stream.ticks)
  const live=!!data&&stream.live&&stream.ticks[stream.ticks.length-1]?.time===data.time&&Date.now()-data.time<45000
  return {data,live,history,loading:result?.asset!==asset,retry:()=>{setResult(undefined);retry(n=>n+1)}}
}
type State=ReturnType<typeof useMarketPulse>
export function PulseLink({pulse,open}:{pulse:State;open:()=>void}){
  return <button onClick={open} className="flex min-h-11 w-full items-center gap-2 py-2 text-sm font-medium">
    <span className="mr-auto">Market pulse</span>
    <span className="text-xs text-gray-600 dark:text-gray-400">{pulse.data?.volatility?(pulse.data.volatility==='High'?'Big price swings':pulse.data.volatility==='Low'?'Small price swings':'Typical price swings'):'Price trends'}</span>
    <ChevronRight className="h-4 w-4 text-gray-500"/>
  </button>
}
const currency=(n:number)=>n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:n<10?4:2})
const clock=(t:number)=>new Date(t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
const tone=(n:number)=>n>0?'text-emerald-700 dark:text-emerald-400':n<0?'text-red-600 dark:text-red-400':''
function Delta({n}:{n:number}){return <span className={tone(n)}>{stockChangePercent(n)}</span>}
function Credit(){return <a className="flex min-h-11 items-center justify-center gap-1.5 text-xs text-gray-600 dark:text-gray-400" href="https://www.coingecko.com/en/api?utm_source=pocket&utm_medium=referral" target="_blank" rel="noopener noreferrer">
  Data powered by
  <img alt="CoinGecko" src="/brand/CG-Lockup-2.svg" className="w-20 dark:hidden"/>
  <img alt="CoinGecko" src="/brand/CG-Lockup.svg" className="hidden w-20 dark:block"/>
</a>}
export type PulseRound={price:number;until:number}
const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value))
type Finger={x:number;y:number}
function useChartWindow(series:Point[],active:string){
  const [selection,pick]=useState<number|null>(null)
  const [view,move]=useState<{start:number;count:number;range:string;follow:boolean}|null>(null)
  const [tracking,track]=useState(false)
  const pointers=useRef(new Map<number,Finger>())
  const start=useRef({x:0,y:0,width:1,from:0,count:0,gap:0,anchor:0,mode:'idle'})
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined)
  function reset(){
    clearTimeout(timer.current)
    pointers.current.clear()
    start.current.mode='idle'
    pick(null);move(null);track(false)
  }
  useEffect(()=>{reset();return ()=>clearTimeout(timer.current)},[active])
  const total=series.length
  const count=view?.range===active?Math.min(view.count,total):total
  const from=count<total&&view?(view.follow?total-count:clamp(series.findIndex(p=>p[0]>=view.start),0,total-count)):0
  const points=series.slice(from,from+count)
  const minCount=Math.min(total,6)
  function adjust(size:number,left:number){
    const n=clamp(Math.round(size),minCount,total)
    const i=clamp(Math.round(left),0,total-n)
    move(n===total?null:{start:series[i][0],count:n,range:active,follow:i+n===total})
  }
  function zoom(factor:number){
    const next=clamp(Math.round(count*factor),minCount,total)
    pick(null);track(false)
    adjust(next,from+count-next)
  }
  function inspect(x:number,width:number){
    const fraction=clamp((x/width*320-6)/308,0,1)
    const time=points[0][0]+fraction*(points[count-1][0]-points[0][0])
    const closest=points.reduce((best,p)=>Math.abs(p[0]-time)<Math.abs(best[0]-time)?p:best)
    pick(closest[0]);track(true)
  }
  const local=(e:React.PointerEvent<SVGSVGElement>)=>{
    const box=e.currentTarget.getBoundingClientRect()
    return {x:e.clientX-box.left,y:e.clientY-box.top,width:box.width}
  }
  function down(e:React.PointerEvent<SVGSVGElement>){
    if(e.button!==0||pointers.current.size>=2)return
    const f=local(e),map=pointers.current
    e.currentTarget.setPointerCapture(e.pointerId)
    map.set(e.pointerId,f)
    clearTimeout(timer.current)
    if(map.size===2){
      const [a,b]=[...map.values()]
      const gap=Math.max(10,Math.hypot(b.x-a.x,b.y-a.y))
      start.current={...f,mode:'pinch',from,count,gap,anchor:from+count}
      pick(null);track(false)
      return
    }
    start.current={...f,from,count,mode:'hold',gap:0,anchor:0}
    timer.current=setTimeout(()=>{
      if(start.current.mode==='hold'){
        start.current.mode='inspect'
        inspect(f.x,f.width)
      }
    },340)
  }
  function drag(e:React.PointerEvent<SVGSVGElement>){
    const map=pointers.current,s=start.current
    if(!map.has(e.pointerId))return
    const f=local(e)
    map.set(e.pointerId,f)
    if(s.mode==='pinch'&&map.size===2){
      const [a,b]=[...map.values()]
      const gap=Math.max(10,Math.hypot(b.x-a.x,b.y-a.y))
      const next=clamp(Math.round(1+(s.count-1)*s.gap/gap),minCount,total)
      adjust(next,s.anchor-next)
      return
    }
    if(s.mode==='hold'&&Math.hypot(f.x-s.x,f.y-s.y)>7){
      clearTimeout(timer.current)
      s.mode=tracking||count===total?'inspect':'pan'
    }
    if(s.mode==='inspect')inspect(f.x,f.width)
    if(s.mode==='pan')adjust(s.count,s.from-(f.x-s.x)*(s.count-1)/s.width)
  }
  function end(e:React.PointerEvent<SVGSVGElement>){
    if(!pointers.current.delete(e.pointerId))return
    clearTimeout(timer.current)
    if(start.current.mode==='hold'||e.type==='pointercancel'){pick(null);track(false)}
    start.current.mode='idle'
  }
  const index=points.findIndex(p=>p[0]===selection)
  const i=index<0?count-1:index
  function key(e:React.KeyboardEvent){
    if(e.key==='Escape'){e.preventDefault();reset();return}
    if(['+','=','-'].includes(e.key)){e.preventDefault();zoom(e.key==='-'?1.65:0.6);return}
    const next:Record<string,number>={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:count-1}
    if(Object.prototype.hasOwnProperty.call(next,e.key)){
      e.preventDefault()
      pick(points[clamp(next[e.key],0,count-1)][0]);track(true)
    }
  }
  return {points,index,i,reset,zoomed:count<total,
    handlers:{onPointerDown:down,onPointerMove:drag,onPointerUp:end,onPointerCancel:end,onLostPointerCapture:end,onKeyDown:key,onDoubleClick:reset,
      onContextMenu:(e:React.MouseEvent)=>e.preventDefault(),onBlur:(e:React.FocusEvent)=>{if(!(e.relatedTarget instanceof Element&&e.relatedTarget.hasAttribute("data-pulse-return"))){pick(null);track(false)}}}}
}

function Trend({data:d,round,slot,live}:{live:boolean;data:Pulse;slot:HTMLSpanElement|null;round?:PulseRound}){
  const [period,select]=useState('24h')
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    if(!round)return
    const update=()=>setNow(Date.now())
    update()
    const timer=setTimeout(update,Math.max(0,round.until-Date.now()+1))
    document.addEventListener('visibilitychange',update)
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',update)}
  },[round])
  const target=round&&round.until>now&&round.until>Date.now()?round.price:null
  const ranges:Record<string,Point[]>={'1h':d.prices.filter(p=>p[0]>=d.time-3600000),'4h':d.prices.filter(p=>p[0]>=d.time-14400000),'24h':d.prices,'7d':d.week}
  const active=ranges[period].length>=2?period:'24h'
  const {points,index,i,reset,zoomed,handlers}=useChartWindow(ranges[active],active)
  const last=points.length-1
  const low=Math.min(...points.map(p=>p[1])),high=Math.max(...points.map(p=>p[1]))
  const bottom=Math.min(low,target??low),top=Math.max(high,target??high)
  const height=280
  const x=(i:number)=>6+308*(points[i][0]-points[0][0])/(points[last][0]-points[0][0])
  const y=(price:number)=>top===bottom?height/2:height-12-(height-24)*(price-bottom)/(top-bottom)
  const ticks=top===bottom?[top]:Array.from({length:5},(_,n)=>top-(top-bottom)*n/(4))
  const [time,price]=points[i]
  const atLiveEdge=live&&index<0&&time===d.time
  const tip=y(points[last][1])
  const previousTip=useRef({tip,active,time:points[last][0]})
  const tailLine=useRef<SVGLineElement>(null)
  useEffect(()=>{
    const previous=previousTip.current
    previousTip.current={tip,active,time:points[last][0]}
    const line=tailLine.current
    if(!line||!atLiveEdge||previous.active!==active||previous.time>=time||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const start=performance.now()
    let task=0
    const animate=(t:number)=>{
      const fraction=Math.min(1,Math.max(0,(t-start)/240))
      line.setAttribute('y2',String(tip+(previous.tip-tip)*(1-fraction)**3))
      if(fraction<1)task=requestAnimationFrame(animate)
    }
    animate(start)
    return ()=>{cancelAnimationFrame(task);line.setAttribute('y2',String(tip))}
  },[tip,time,active,atLiveEdge])
  const change=(index<0&&!zoomed?(active==='24h'?d.daily:active==='1h'?d.hourly:null):null)??(price/points[0][1]-1)*100
  const date=(t:number)=>new Date(t).toLocaleDateString([],{month:'short',day:'numeric'})
  const label=(t:number)=>active==='7d'&&!zoomed?date(t):(active==='24h'||active==='7d'?date(t)+' ':'')+clock(t)
  const firstTime=points[0][0]
  const since=(new Date(firstTime).toDateString()===new Date().toDateString()?'':date(firstTime)+' ')+clock(firstTime)
  const historical=index>=0||points[last][0]<d.time
  const priceRow=<div className="flex min-w-0 items-center justify-between gap-1 tabular-nums">
      <div><strong className="font-semibold tracking-tight" style={{fontSize:'clamp(18px, 5.6vw, 24px)'}}>{currency(price)}</strong>
        <p className="text-xs text-gray-600 dark:text-gray-400">{atLiveEdge?<span data-pulse-live="" className="font-semibold text-emerald-700 dark:text-emerald-400">Live </span>:index<0?'As of ':''}{index>=0||active==='7d'?date(time)+' ':''}{atLiveEdge?new Date(time).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',second:'2-digit'}):clock(time)}</p></div>
      <span className="ml-auto text-right text-sm font-semibold"><Delta n={change}/><span className="block text-xs font-normal text-gray-500 dark:text-gray-400">{index>=0||zoomed?'Since '+since:active}</span></span>
    </div>
  return <figure className="space-y-3">
    {slot&&(zoomed||index>=0)&&createPortal(<button data-pulse-return="" type="button" className="h-11 min-w-11 whitespace-nowrap text-xs font-medium" onPointerDown={e=>e.preventDefault()} onClick={reset}>{historical?(live?'Back to live':'Latest'):'Reset'}</button>,slot)}
    {priceRow}
    <div className="flex items-center justify-between text-xs tabular-nums text-gray-600 dark:text-gray-400" aria-label="Sampled price range">
      <span>High <b className="font-medium text-gray-950 dark:text-white">{currency(high)}</b></span>
      <span>Low <b className="font-medium text-gray-950 dark:text-white">{currency(low)}</b></span>
    </div>
    <div className="relative" style={{paddingRight:78}}>
    <svg viewBox={'0 0 320 '+height} preserveAspectRatio="none" role="slider" tabIndex={0} aria-label="Explore price history" aria-valuemin={0} aria-valuemax={last} aria-valuenow={i} aria-valuetext={currency(price)+' '+new Date(time).toLocaleString()}
      style={{height:'clamp(220px, 32dvh, 340px)',touchAction:'pan-y',userSelect:'none'}}
      className={'block w-full '+tone(change)} {...handlers}>
      {ticks.map((value,j)=><path key={j} d={'M6 '+y(value)+'H314'} stroke="#8995a6" strokeOpacity=".25" strokeDasharray="3 4"/>)}
      {target!==null&&<path data-pulse-target={target} d={'M6 '+y(target)+'H314'} stroke="#8794a6" strokeWidth="1.4" strokeDasharray="6 4"/>}
      <polyline fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" points={points.slice(0,-1).map((p,j)=>x(j)+','+y(p[1])).join(' ')}/>
      <line ref={tailLine} x1={x(last-1)} y1={y(points[last-1][1])} x2={x(last)} y2={tip} stroke="currentColor" strokeWidth="1.8" vectorEffect="non-scaling-stroke"/>
      {index>=0&&<path data-pulse-crosshair="" d={'M'+x(i)+' 0V'+height+' M0 '+y(price)+'H320'} stroke="currentColor" opacity=".65" strokeDasharray="3 2"/>}
    </svg>
    <div className={'pointer-events-none absolute inset-y-0 left-0 '+tone(change)} style={{right:78}}>
      {[points.findIndex(p=>p[1]===high),points.findIndex(p=>p[1]===low),i].map((idx,j)=><span key={j}
        className="absolute rounded-full bg-current" style={{left:x(idx)/3.2+'%',top:y(points[idx][1])/height*100+'%',width:j===2?8:5,height:j===2?8:5,transform:'translate(-50%,-50%)',transition:j===2&&atLiveEdge&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches?'top 240ms ease-out':'none'}}>
        {j===2&&<span className={'absolute -inset-1 rounded-full bg-current opacity-20'+(atLiveEdge?' motion-safe:animate-pulse':'')}/>}
      </span>)}
    </div>
    <div aria-label="Price scale" className="pointer-events-none absolute inset-y-0 right-0 w-[76px] text-right text-[11px] tabular-nums text-gray-500 dark:text-gray-400">
      {ticks.map((value,j)=>Math.abs(y(value)-y(price))>32&&<span key={j} className="absolute right-0 -translate-y-1/2" style={{top:y(value)/height*100+'%'}}>{currency(value)}</span>)}
      <span className="absolute right-0 -translate-y-1/2 rounded px-1 py-0.5 font-medium text-white" style={{top:y(price)/height*100+'%',background:index>=0||change===0?'#475569':change<0?'#be374c':'#008858'}}>{currency(price)}</span>
    </div>
    </div>
    <div style={{paddingRight:78}} className="flex justify-between text-[11px] tabular-nums text-gray-500 dark:text-gray-400">
      <span>{label(points[0][0])}</span>
      {(active==='1h'||active==='4h')&&<span>{clock((firstTime+points[last][0])/2)}</span>}
      <span>{label(points[last][0])}</span>
    </div>
    {round&&<div role="status" className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">{target!==null?<>Price to beat <span className="font-semibold tabular-nums">{currency(target)}</span></>:'Round ended'}</div>}
    <div className="flex justify-center gap-2">{Object.keys(ranges).filter(p=>ranges[p].length>1).map(p=><button key={p} aria-pressed={active===p} className={'h-11 w-16 rounded-full text-sm font-medium '+(active===p?'bg-gray-950 text-white dark:bg-white dark:text-gray-950':'')} onClick={()=>{select(p);reset()}}>{p}</button>)}</div>
    <Credit/>
  </figure>
}
export default function PocketMarketPulse({pulse,name,asset,round,slot}:{slot:HTMLSpanElement|null;pulse:State;name:string;asset:string;round?:PulseRound}){
  const d=pulse.data
  if(!d)return pulse.loading?<div role="status" className="py-10 text-center"><PocketAmountShimmer label="Loading market pulse" className="w-28"/></div>:<div className="space-y-4 py-12 text-center text-sm"><p>We could not load {name} price history. You can still return to the market.</p><button onClick={pulse.retry} className="min-h-11 font-semibold">Try again</button></div>
  // The last sample may be an unfinished interval. Use the last complete pair
  // and label its end time instead of treating a partial move as five minutes.
  const samples=pulse.history?.prices??d.prices
  const end=samples[samples.length-2],start=samples[samples.length-3]
  const completed=d.five===null&&start&&end&&d.time-end[0]<=600000&&Math.abs(end[0]-start[0]-300000)<=1000
  const shortMove=completed?(end[1]/start[1]-1)*100:d.five
  const rows=[[completed?'5 minutes to '+clock(end[0]):'5 minutes',shortMove],['1 hour',d.hourly],['24 hours',d.daily]] as const
  const row='flex items-center justify-between gap-3 py-2 text-sm tabular-nums'
  return <section className="space-y-5 text-gray-950 dark:text-white">
    <h2 className="flex items-center gap-2 text-lg font-semibold"><PocketPredictionAssetIcon asset={asset} size={32}/>{name}<span className="text-sm font-normal text-gray-500 dark:text-gray-400">{asset}/USD</span></h2>
    {(asset==='ANT'||asset==='NVDA')&&<p className="text-xs leading-5 text-gray-600 dark:text-gray-400">Tokenized {name} &middot; 5-minute samples</p>}
    <Trend live={pulse.live} slot={slot} data={d} round={round}/>
    <div><h3 className="mb-1 font-semibold">Price movement</h3>
      {rows.map(([label,n])=><div key={label} className={row}>{label}{n===null?<span className="text-xs text-gray-500 dark:text-gray-400">Insufficient data</span>:<Delta n={n}/>}</div>)}
      {d.typical!==null&&<div className={row}><span>Typical 5-minute move<small className="block text-xs text-gray-600 dark:text-gray-400">Over the past day</small></span><span>{currency(d.typical)}</span></div>}
    </div>
    <div className="border-t border-gray-100 pt-4 dark:border-neutral-800"><h3 className="mb-1 font-semibold">Market activity</h3>
      {d.volatility&&<div className={row}><span>Price swings<small className="block text-xs text-gray-600 dark:text-gray-400">In the past hour</small></span><span className="text-right">{swingLabel(d.volatility)}</span></div>}
      {d.volume!==null&&<div className="py-2 text-sm tabular-nums">
        <div className="flex items-center justify-between gap-3">24h trading volume<span>{d.volume.toLocaleString('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2})}</span></div>
        {d.volumeChange!==null&&<p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
          <span className={tone(d.volumeChange)}>{d.volumeChange===0?'Unchanged':(d.volumeChange>0?'Up ':'Down ')+(Math.abs(d.volumeChange)<0.01?'<0.01':Math.abs(d.volumeChange).toFixed(2))+'%'}</span> from the previous 24h
        </p>}
      </div>}
    </div>
    <p className="text-xs leading-5 text-gray-600 dark:text-gray-400">{asset==='ANT'||asset==='NVDA'?'Tokenized prices can differ from the settlement price. Check the rules for this World market.':'World decides the result using the prices and times in the market rules.'}</p>
  </section>
}
