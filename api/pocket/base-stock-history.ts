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
  const min=now-windows[range][3]*86400000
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
const cache=new Map<string,{next:number,task:Promise<History>}>()
export async function baseStockHistory(req:Request,res:Response){
  const address=typeof req.query.address==='string'?req.query.address.toLowerCase():''
  const pool=pools.get(address),range=req.query.range
  if(!Object.values(baseStocks).some(s=>s.address===address)||typeof range!=='string'||!Object.hasOwn(windows,range))return res.status(400).json({ok:false})
  const key=address+':'+range,period=range as Range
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
      return parseStockCandles(await r.json(),address,period,Date.now())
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
