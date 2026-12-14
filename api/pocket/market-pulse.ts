type Point=[number,number]
type History={prices:Point[],volumes:Point[]}
const ids=new Map([['BTC','bitcoin'],['ETH','ethereum'],['SOL','solana'],['HYPE','hyperliquid'],['XRP','ripple'],['ZEC','zcash']])
export const pulseCoinId=(asset:string)=>ids.get(asset)
const minute=60000, hour=60*minute, day=24*hour
const cache=new Map<string,{expires:number,task:Promise<History>}>()

function samples(input:unknown,now:number,volume=false):Point[]{
  if(!Array.isArray(input))return []
  const values=new Map<number,number>()
  for(const pair of input){
    if(!Array.isArray(pair))continue
    const [t,v]=pair
    if(Number.isSafeInteger(t)&&t>=now-8*day&&t<=now+minute&&Number.isFinite(v)&&(volume?v>=0:v>0))values.set(t,v)
  }
  return Array.from(values.entries()).sort((a,b)=>a[0]-b[0])
}
function history(id:string,days:1|7,key:string){
  const slot=id+':'+days,now=Date.now()
  const existing=cache.get(slot)
  if(existing&&existing.expires>now)return existing.task
  const task=(async()=>{
    const stock=id==='anthropic'||id==='nvidia'
    const path=stock?'rwas/'+id+'/market_chart?days=':'coins/'+id+'/market_chart?vs_currency=usd&days='
    const response=await fetch('https://pro-api.coingecko.com/api/v3/'+path+days,{
      headers:{'x-cg-pro-api-key':key},redirect:'error',signal:AbortSignal.timeout(5500)
    })
    if(!response.ok){console.warn('market-pulse provider status',id,days,response.status);throw Error('Pulse unavailable')}
    const raw=await response.json()
    const prices=samples(stock?raw?.tokenized_prices:raw?.prices,Date.now())
    if(prices.length<2)throw Error('Missing samples')
    return {prices,volumes:samples(stock?raw?.tokenized_total_volumes:raw?.total_volumes,Date.now(),true)}
  })()
  const entry={expires:now+(days===1?minute:30*minute),task}
  cache.set(slot,entry)
  task.catch(()=>{entry.expires=Date.now()+minute})
  return task
}
function closest(points:Point[],time:number,tolerance:number){
  let match:Point|undefined
  for(const point of points){
    const delta=Math.abs(point[0]-time)
    if(delta<=tolerance&&(!match||delta<Math.abs(match[0]-time)))match=point
  }
  return match?.[1]
}
const change=(price:number,base?:number)=>base&&base>0?(price/base-1)*100:null
export function pulseMetrics(prices:Point[]){
  const moves:number[]=[],returns:{time:number,r:number}[]=[]
  for(let i=1;i<prices.length;i++){
    const [t,value]=prices[i], [before,previous]=prices[i-1]
    if(Math.abs(t-before-5*minute)>minute)continue
    moves.push(Math.abs(value-previous))
    returns.push({time:t,r:Math.log(value/previous)})
  }
  moves.sort((a,b)=>a-b)
  const mid=Math.floor(moves.length/2)
  const typical=moves.length>=216?(moves[mid]+moves[Math.floor((moves.length-1)/2)])/2:null
  const end=prices[prices.length-1][0]
  const windows=Array.from({length:24},(_,i)=>{
    const bucket=returns.filter(p=>p.time>end-(i+1)*hour&&p.time<=end-i*hour)
    return bucket.length>=10?Math.sqrt(bucket.reduce((n,p)=>n+p.r*p.r,0)/bucket.length):null
  })
  const current=windows[0],previous=windows.slice(1).filter((n):n is number=>n!==null).sort((a,b)=>a-b)
  const volatility=current===null||previous.length<18?null:current>previous[Math.floor(previous.length*0.75)]?'High':current<previous[Math.floor(previous.length*0.25)]?'Low':'Moderate'
  return {typical,volatility}
}
export async function marketPulse(asset:unknown){
  const id=asset==='ANT'?'anthropic':asset==='NVDA'?'nvidia':typeof asset==='string'?ids.get(asset):undefined
  if(!id)throw Object.assign(Error('Invalid asset'),{status:400})
  const key=process.env.COINGECKO_PRO_API_KEY?.trim()
  if(!key)throw Error('Pulse unavailable')
  const [recent,weekly]=await Promise.all([history(id,1,key),history(id,7,key).catch(()=>null)])
  const {prices,volumes}=recent
  const [time,price]=prices[prices.length-1]
  if(Date.now()-time>10*minute)throw Error('Stale price')
  const week=weekly?.prices.filter(([t])=>t<time-30*minute&&t>=time-7*day)??[]
  const base=closest(prices,time-day,6*minute)??closest(week,time-day,31*minute)
  const volume=closest(volumes,time,6*minute)??null
  const oldVolume=closest(volumes,time-day,6*minute)??closest(weekly?.volumes??[],time-day,31*minute)
  return {asset,source:'CoinGecko',...(asset==='ANT'||asset==='NVDA'?{instrument:'tokenized-stock'}:{}),time,price,...pulseMetrics(prices),
    five:change(price,closest(prices,time-5*minute,minute)),
    hourly:change(price,closest(prices,time-hour,3*minute)),daily:change(price,base),
    volume,volumeChange:volume===null?null:change(volume,oldVolume),
    prices,week:week.length>=150&&week[0][0]<=time-7*day+2*hour&&week[week.length-1][0]>=time-2*hour?[...week,[time,price]]:[]}
}
