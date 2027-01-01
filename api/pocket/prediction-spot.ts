const pairs=new Map(Object.entries({BTC:'XBTUSD',ETH:'ETHUSD',SOL:'SOLUSD',XRP:'XRPUSD',HYPE:'HYPEUSD',ZEC:'ZECUSD'}))
type Point={time:number;price:number}
type Series={status:'live'|'delayed'|'unavailable'|'sources-disagree';last:Point|null;points:Point[]}
type Venue='kraken'|'coinbase'
type Cached<T>={until:number;value?:T;pending?:Promise<T|undefined>}

// One ticker and one history slot per venue and symbol, shared by all durations.
function cache<T>(clock:()=>number,ttl:number,retain=false){
 const entries=new Map<string,Cached<T>>()
 return (key:string,load:()=>Promise<T>)=>{
  const entry:Cached<T>=entries.get(key)??{until:0}
  if(entry.pending)return entry.pending
  if(entry.until>clock())return Promise.resolve(entry.value)
  entries.set(key,entry)
  entry.pending=load().then(value=>{
   entry.value=value;entry.until=clock()+ttl;return value
  }).catch(()=>{if(!retain)entry.value=undefined;entry.until=clock()+2500;return entry.value}).finally(()=>{entry.pending=undefined})
  return entry.pending
 }
}

export function createPredictionSpot(read=fetch,clock=Date.now){
 const ticker=cache<Point>(clock,3500),history=cache<Point[]>(clock,30000,true)
 const verified=new Map<string,Point>()
 async function json(url:string,timeout:number){
  const response=await read(url,{signal:AbortSignal.timeout(timeout),cache:'no-store'})
  if(!response.ok)throw Error('Spot feed unavailable')
  const data=await response.json()
  if(data?.error?.length)throw Error('Spot feed unavailable')
  return data
 }
 function krakenRows(data:any){
  const rows=Object.entries(data?.result??{}).find(([k])=>k!=='last')?.[1]
  if(!Array.isArray(rows))throw Error('Missing Kraken data')
  return rows
 }
 return async function spot(asset:string,open:number,close:number):Promise<Series>{
  const pair=pairs.get(asset)
  if(!pair||!Number.isSafeInteger(open)||!Number.isSafeInteger(close)||close<=open||close-open>3600)throw Object.assign(Error('Invalid spot-price request.'),{status:400})
  const kraken='https://api.kraken.com/0/public/'
  const coinbase='https://api.exchange.coinbase.com/products/'+asset+'-USD/'
  const venues:Venue[]=['kraken','coinbase']
  const feeds=venues.map(venue=>{
   const key=venue+asset,k=venue==='kraken'
   const tick=ticker(key,async()=>{
    const data=await json(k?kraken+'Trades?pair='+pair+'&count=1':coinbase+'ticker',2500)
    const row=k?krakenRows(data).at(-1):data
    const time=k?Number(row?.[2]):Date.parse(row?.time)/1000
    const price=Number(k?row?.[0]:row?.price)
    if(!Number.isFinite(time)||time>clock()/1000+5||!Number.isFinite(price)||price<=0)throw Error('Invalid tick')
    return {time,price}
   })
   const points=history(key,async()=>{
    const now=clock()/1000,since=Math.floor(now/60)*60-3780
    const query=new URLSearchParams({granularity:'60',start:new Date(since*1000).toISOString(),end:new Date(now*1000).toISOString()})
    const data=await json(k?kraken+'OHLC?pair='+pair+'&interval=1&since='+since:coinbase+'candles?'+query,4500)
    const rows=k?krakenRows(data):data
    if(!Array.isArray(rows))throw Error('Invalid candles')
    return rows.flatMap((r:any)=>{
     if(!Array.isArray(r))return []
     const time=Number(r[0])+59,price=Number(r[4])
     return Number.isFinite(time)&&time<=now&&Number.isFinite(price)&&price>0?[{time,price}]:[]
    }).sort((a:Point,b:Point)=>a.time-b.time).slice(-65)
   })
   return {tick,points}
  })
  const ticks=await Promise.all(feeds.map(f=>f.tick))
  const recent=ticks.flatMap((last,i)=>last&&last.time<close&&clock()/1000-last.time<=90?[{last,i}]:[])
    .sort((a,b)=>b.last.time-a.last.time)
  if(!recent.length){
   const last=verified.get(asset)
   if(last&&last.time<close&&clock()/1000-last.time<=90)return {status:'delayed',last,points:[]}
   return {status:'unavailable',last:null,points:[]}
  }
  const [best,other]=recent
  if(other&&clock()/1000-other.last.time<=15&&Math.abs(best.last.price-other.last.price)/Math.min(best.last.price,other.last.price)>0.01){
   verified.delete(asset)
   return {status:'sources-disagree',last:null,points:[]}
  }
  verified.set(asset,best.last)
  // Slow history warms the shared cache without holding the price response.
  let timer:ReturnType<typeof setTimeout>|undefined
  const candles=await Promise.race([feeds[best.i].points,new Promise<undefined>(resolve=>{timer=setTimeout(()=>resolve(undefined),250)})])
  clearTimeout(timer)
  const age=clock()/1000-best.last.time
  if(age>90)return {status:'unavailable',last:null,points:[]}
  return {status:age<=15?'live':'delayed',last:best.last,points:(candles??[]).filter(p=>p.time>=open-60&&p.time<close&&p.time<=best.last.time)}
 }
}
export const worldSpotSeries=createPredictionSpot()
