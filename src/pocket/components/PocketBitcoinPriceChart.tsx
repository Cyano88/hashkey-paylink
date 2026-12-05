import {useEffect,useState} from 'react'
import PocketAmountShimmer from './PocketAmountShimmer'

type Point={time:number;price:number}

const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'})
const timeLabel=(time:number)=>new Date(time*1000).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'})
export default function PocketBitcoinPriceChart({asset,open,close,target}:{asset:string;open:number;close:number;target:string}){
  const product='https://api.exchange.coinbase.com/products/'+asset+'-USD'
  const [points,setPoints]=useState<Point[]>([])
  const [last,setLast]=useState<Point|null>(null)
  const [unavailable,setUnavailable]=useState(false)
  useEffect(()=>{
    let stopped=false
    let task:AbortController|null=null
    let timer:ReturnType<typeof setTimeout>
    let seeded=false
    setLast(null);setPoints([]);setUnavailable(false)
    async function update(){
      if(stopped||document.hidden||task||Date.now()/1000>=close)return
      const request=new AbortController()
      task=request
      const timeout=setTimeout(()=>request.abort(),9000)
      try{
        if(!seeded){
          const search=new URLSearchParams({granularity:'60',start:new Date(open*1000).toISOString(),end:new Date(Math.min(Date.now(),close*1000)).toISOString()})
          const r=await fetch(product+'/candles?'+search,{signal:request.signal})
          if(r.ok){
            const candles=await r.json()
            if(Array.isArray(candles)&&!stopped&&!request.signal.aborted){
              const now=Date.now()/1000
              setPoints(candles.filter(c=>Array.isArray(c)&&Number.isFinite(c[0])&&c[0]>=open&&c[0]+60<=now&&c[0]+60<=close&&Number.isFinite(c[4])&&c[4]>0).map(c=>({time:c[0]+59,price:c[4]})).sort((a,b)=>a.time-b.time))
              seeded=true
            }
          }
        }
        const r=await fetch(product+'/ticker',{signal:request.signal,cache:'no-store'})
        if(!r.ok)throw Error()
        const data=await r.json()
        const tick={time:Date.parse(data.time)/1000,price:Number(data.price)}
        if(!Number.isFinite(tick.price)||tick.price<=0||!(tick.time>=open&&tick.time<close&&tick.time<=Date.now()/1000+5))throw Error()
        if(!stopped&&!request.signal.aborted){
          setLast(prev=>!prev||tick.time>=prev.time?tick:prev)
          setPoints(prev=>{const tail=prev.at(-1);if(tail&&tail.time>=tick.time)return prev;return [...(tail&&Math.floor(tail.time/10)===Math.floor(tick.time/10)?prev.slice(0,-1):prev),tick]})
          setUnavailable(Date.now()/1000-tick.time>30)
        }
      }catch{if(!stopped&&!document.hidden)setUnavailable(true)}
      finally{clearTimeout(timeout);task=null;if(!stopped&&!document.hidden)timer=setTimeout(update,5000)}
    }
    function visibility(){clearTimeout(timer);if(document.hidden)task?.abort();else void update()}
    void update();document.addEventListener('visibilitychange',visibility)
    return ()=>{stopped=true;task?.abort();clearTimeout(timer);document.removeEventListener('visibilitychange',visibility)}
  },[product,open,close])
  const match=target.match(/\$([\d,]+(?:\.\d+)?)/)
  const strike=match?Number(match[1].replaceAll(',','')):null
  const values=points.map(p=>p.price)
  if(strike!==null)values.push(strike)
  const low=Math.min(...values),high=Math.max(...values),pad=Math.max(0.005,(high-low)*0.1)
  const y=(p:number)=>8+125*(high+pad-p)/(high-low+2*pad)
  const x=(t:number)=>3+248*(t-open)/(close-open)
  const shortTime=(t:number)=>new Date(t*1000).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
  const delta=last&&strike!==null?last.price-strike:null
  return <figure className="m-0">
    <div className="mb-4 flex gap-4"><div><p className="text-xs text-gray-600 dark:text-gray-400">Price to beat</p><p className="font-semibold tabular-nums">{strike===null?target:dollars.format(strike)}</p></div>
      <div className="border-l border-gray-200 pl-4 dark:border-neutral-800"><p className="text-xs text-blue-600 dark:text-blue-400">Current price</p>
        <p className="flex flex-wrap items-baseline gap-x-2 font-semibold tabular-nums"><span className="text-blue-600 dark:text-blue-400">{last?dollars.format(last.price):unavailable?'Unavailable':<PocketAmountShimmer/>}</span>
          {delta!==null&&<small className={delta>=0?'text-emerald-700 dark:text-emerald-400':'text-rose-700 dark:text-rose-400'}>{delta>=0?'+':'-'}{dollars.format(Math.abs(delta))}</small>}</p></div></div>
    <svg viewBox="0 0 320 145" role="img" aria-label={asset+' price in US dollars, with its target shown as a dashed line'} className="block w-full text-blue-600 dark:text-blue-400">
      {points.length>0&&[high,(high+low)/2,low].filter((v,i,all)=>all.indexOf(v)===i).map(v=><g key={v}><line x1="3" x2="252" y1={y(v)} y2={y(v)} stroke="currentColor" opacity=".13"/><text x="318" y={y(v)+3} textAnchor="end" fill="currentColor" className="fill-gray-500 text-[8px] dark:fill-gray-400">{dollars.format(v)}</text></g>)}
      {strike!==null&&<line x1="3" x2="252" y1={y(strike)} y2={y(strike)} className="stroke-gray-500" strokeDasharray="4 4"/>}
      {points.length>0&&<polyline points={points.map(p=>x(p.time)+','+y(p.price)).join(' ')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"/>}
      {last&&<circle cx={x(last.time)} cy={y(last.price)} r="3.5" fill="currentColor"/>}
    </svg>
    <div className="flex w-4/5 justify-between text-xs tabular-nums text-gray-500"><span>{shortTime(open)}</span><span>{shortTime((open+close)/2)}</span><span>{shortTime(close)}</span></div>
    <figcaption className="mt-3 flex justify-between gap-2 text-xs text-gray-600 dark:text-gray-400"><span>Coinbase {asset}/USD</span><span>{last?'As of '+timeLabel(last.time):unavailable?'Price unavailable':''}</span></figcaption>
  </figure>
}
