import type {Request,Response} from 'express'
import {baseStocks} from './base-stock-assets.js'

const pools=new Map([
  [String(baseStocks.NVDAc.address),'0xf668e21993f0acd7ab00bb1cfbaed0df28a3c8ec'],
  [String(baseStocks.AAPLc.address),'0xf5fcb9cdafce67d50afef298f88e709d2b946ba6']
])
const windows={
  '1D':['minute',5,288,1],'5D':['hour',1,120,5],'1M':['hour',4,180,30],
  '6M':['day',1,180,180],'1Y':['day',1,365,365],ALL:['day',1,1000,1000]
} as const
type Range=keyof typeof windows
export function parseStockCandles(raw:any,address:string,range:Range,now:number){
  const list=raw?.data?.attributes?.ohlcv_list
  if(raw?.meta?.base?.address?.toLowerCase()!==address||!Array.isArray(list)||list.length>1000)throw Error('Unexpected stock history')
  const min=range==='ALL'?trackingStart:now-windows[range][3]*86400000
  const series=new Map<number,{time:number;usd:number;open?:number;high?:number;low?:number;volume?:number}>()
  for(const row of list){
    if(!Array.isArray(row))continue
    const time=row[0]*1000,usd=row[4]
    if(!Number.isSafeInteger(time)||time<min||time>now||!Number.isFinite(usd)||usd<=0)continue
    const [,open,high,low]=row
    const valid=[open,high,low].every(Number.isFinite)&&low>0&&low<=Math.min(open,usd)&&high>=Math.max(open,usd)
    const volume=Number.isFinite(row[5])&&row[5]>=0?{volume:row[5] as number}:{}
    series.set(time,valid?{time,usd,open,high,low,...volume}:{time,usd})
  }
  const points=[...series.values()].sort((a,b)=>a.time-b.time)
  if(!points.length&&list.length&&!list.some(row=>Array.isArray(row)&&Number.isSafeInteger(row[0])&&row[0]>0&&row[0]*1000<min&&Number.isFinite(row[4])&&row[4]>0))throw Error('Invalid market history')
  return {address,range,points,fetchedAt:now,complete:points.length>=2,source:'CoinGecko'}
}

type History=ReturnType<typeof parseStockCandles>
const DAY=86400000
const trackingStart=Date.UTC(2021,8,1)
const stable='base_0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const archiveMemo=new Map<string,{until:number;result:Promise<any>}>()
function cachedArchive<T>(key:string,request:()=>Promise<T>):Promise<T>{
  const hit=archiveMemo.get(key)
  if(hit&&hit.until>Date.now())return hit.result
  const result=request().catch(e=>{archiveMemo.delete(key);throw e})
  archiveMemo.set(key,{result,until:Date.now()+12*3600000})
  if(archiveMemo.size>512)archiveMemo.delete(archiveMemo.keys().next().value!)
  return result
}
type ArchiveRead=(path:string)=>Promise<any>
export async function extendStockHistory(history:History,read:ArchiveRead){
  const {address,points}=history
  if(!points.length||!['6M','1Y','ALL'].includes(history.range))return history
  const floor=history.range==='ALL'?trackingStart:history.fetchedAt-windows[history.range][3]*DAY
  const first=points[0].time
  if(first-floor<DAY)return history
  const all=[...points]
  let incomplete=false
  try{
    // A single provider page spans at most six months, even for ALL.
    const primary=pools.get(address)
    let cursor=first
    for(let n=0;n<12&&cursor>floor&&history.fetchedAt-first>=170*DAY;n++){
      const path=(primary?'pools/'+primary:'tokens/'+address)+'/ohlcv/day?currency=usd&'+(primary?'token=base&':'')+'aggregate=1&limit=180&before_timestamp='+Math.floor((cursor-1)/1000)
      const previous=await cachedArchive(address+':'+path,async()=>parseStockCandles(await read(path),address,'ALL',cursor-1).points)
      if(!previous.length)break
      all.unshift(...previous.filter(p=>p.time>=floor&&p.time<cursor))
      cursor=previous[0].time
      if(previous.length<180&&previous[previous.length-1].time-cursor<169*DAY)break
    }
    if(cursor<=floor)return {...history,points:all,complete:all.length>=2}
    const response=await cachedArchive(address+':markets',()=>read('tokens/'+address+'/pools'))
    if(!Array.isArray(response?.data))throw Error('Missing pool history')
    const candidates=response.data.flatMap((p:any)=>{
      const pool=String(p?.attributes?.address).toLowerCase()
      const start=Date.parse(p?.attributes?.pool_created_at)
      const base=p?.relationships?.base_token?.data?.id?.toLowerCase()
      const quote=p?.relationships?.quote_token?.data?.id?.toLowerCase()
      if(base!=='base_'+address||quote!==stable||!/^0x[a-f0-9]{40}$/.test(pool)||!Number.isFinite(start)||start>=cursor)return []
      return [{pool,start:Math.floor(start/DAY)*DAY}]
    }).sort((a:{start:number},b:{start:number})=>a.start-b.start)
    const oldest=candidates[0]
    if(!oldest)return {...history,points:all,complete:all.length>=2}
    // Keep the primary market intact. Backfill strictly earlier UTC days only.
    const min=Math.max(floor,oldest.start)
    let before=cursor
    for(let page=0;page<12&&before>min;page++){
      const until=before/1000-1
      const path='pools/'+oldest.pool+'/ohlcv/day?currency=usd&token=base&aggregate=1&limit=180&before_timestamp='+until
      const older=await cachedArchive(address+':'+path,async()=>{
        const raw=await read(path)
        return parseStockCandles(raw,address,'ALL',before-1).points
      })
      const prefix=older.filter(p=>p.time>=min&&p.time<before)
      if(prefix.length)all.unshift(...prefix)
      before=older.length?older[0].time:before-180*DAY
    }
    incomplete=before>min
  }catch{incomplete=true}
  return {...history,points:all,complete:all.length>=2,archivePartial:incomplete,primaryFrom:first}
}
const cache=new Map<string,{next:number,task:Promise<History>}>()
export async function baseStockHistory(req:Request,res:Response){
  const address=typeof req.query.address==='string'?req.query.address.toLowerCase():''
  const pool=pools.get(address),range=req.query.range
  if(!Object.values(baseStocks).some(s=>s.address===address)||typeof range!=='string'||!Object.hasOwn(windows,range))return res.status(400).json({ok:false})
  const archive=req.query.archive==='1'&&['6M','1Y','ALL'].includes(range)
  const key=address+':'+range+(archive?':archive':''),period=range as Range
  const now=Date.now()
  let entry=cache.get(key)
  if(!entry||entry.next<=now){
    const [frame,aggregate,limit]=windows[period]
    const task=(async()=>{
      const token=process.env.COINGECKO_PRO_API_KEY?.trim()
      if(!token)throw Error('No pricing service')
      const url='https://pro-api.coingecko.com/api/v3/onchain/networks/base/'+(pool?'pools/'+pool:'tokens/'+address)+'/ohlcv/'+frame+
        '?currency=usd&'+(pool?'token=base&':'')+'aggregate='+aggregate+'&limit='+limit
      const r=await fetch(url,{signal:AbortSignal.timeout(8500),redirect:'error',headers:{'x-cg-pro-api-key':token}})
      if(!r.ok)throw Error('Prices unavailable')
      const history=parseStockCandles(await r.json(),address,period,Date.now())
      if(!archive)return history
      const signal=AbortSignal.timeout(9000)
      return extendStockHistory(history,async path=>{
        const result=await fetch('https://pro-api.coingecko.com/api/v3/onchain/networks/base/'+path,{signal,redirect:'error',headers:{'x-cg-pro-api-key':token}})
        if(!result.ok)throw Error('Archive unavailable')
        return result.json()
      })
    })()
    entry={next:now+(period==='1D'?60000:300000),task}
    cache.set(key,entry)
  }
  try{
    const history=await entry.task
    if(!history.points.length)entry.next=history.fetchedAt+300000
    res.setHeader('Cache-Control','public, max-age=30')
    return res.json({ok:true,history})
  }catch{entry.next=Math.min(entry.next,now+30000);return res.status(503).json({ok:false})}
}
