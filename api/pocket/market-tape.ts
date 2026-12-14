import {pulseCoinId} from './market-pulse.js'

const symbols=['BTC','SOL','ETH','HYPE','XRP','ZEC']
type Price={asset:string;price:number;time:number;daily:number}
let quotes:Price[]=[],next=0,pending:Promise<void>|undefined
export async function marketTape(fetcher=fetch){
  const key=process.env.COINGECKO_PRO_API_KEY?.trim()
  if(!pending&&key&&Date.now()>=next){
    next=Date.now()+20000
    pending=(async()=>{
      const ids=symbols.map(pulseCoinId).join(',')
      const url='https://pro-api.coingecko.com/api/v3/simple/price?vs_currencies=usd&include_last_updated_at=true&include_24hr_change=true&ids='+ids
      const response=await fetcher(url,{headers:{'x-cg-pro-api-key':key},signal:AbortSignal.timeout(4000),redirect:'error'})
      if(!response.ok)return
      const data=await response.json()
      const fresh:Price[]=[]
      for(const asset of symbols){
        const row=data?.[pulseCoinId(asset)!],time=row?.last_updated_at*1000
        if(!Number.isSafeInteger(time)||time>Date.now()+5000||time<Date.now()-60000||
           !Number.isFinite(row.usd)||row.usd<=0||!Number.isFinite(row.usd_24h_change))continue
        fresh.push({asset,time,price:row.usd,daily:row.usd_24h_change})
      }
      if(fresh.length)quotes=fresh
    })().catch(()=>{}).finally(()=>{pending=undefined})
  }
  await pending
  return quotes.filter(q=>q.time>Date.now()-60000)
}
