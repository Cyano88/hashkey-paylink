import {pulseCoinId} from './market-pulse.js'

const symbols=['BTC','SOL','ETH','HYPE','XRP','ZEC']
const ids=new Map([...symbols.map(symbol=>[symbol,pulseCoinId(symbol)!] as const),['EURC','euro-coin'] as const])
type Spot={asset:string;price:number;time:number;daily?:number}

// Share one public CoinGecko request with Predict. Wallet prices don't require
// 24h change, and EURC must never become a prediction market by accident.
export function createSpotBatch(now=Date.now){
 const cache=new Map<string,Spot>()
 let next=0,pending:Promise<void>|undefined
 return async(fetcher=fetch)=>{
  const key=process.env.COINGECKO_PRO_API_KEY?.trim()
  if(!pending&&key&&now()>=next){
    next=now()+20000
    pending=(async()=>{
      const url='https://pro-api.coingecko.com/api/v3/simple/price?vs_currencies=usd&include_last_updated_at=true&include_24hr_change=true&ids='+[...ids.values()].join(',')
      const response=await fetcher(url,{headers:{'x-cg-pro-api-key':key},signal:AbortSignal.timeout(2400),redirect:'error'})
      if(!response.ok)return
      const data=await response.json()
      for(const [asset,id] of ids){
        const row=data?.[id],time=row?.last_updated_at*1000
        if(!Number.isSafeInteger(time)||time>now()+5000||time<=now()-60000||
           !Number.isFinite(row?.usd)||row.usd<=0||time<(cache.get(asset)?.time??0))continue
        cache.set(asset,{asset,time,price:row.usd,daily:row.usd_24h_change})
      }
    })().catch(()=>{}).finally(()=>{pending=undefined})
  }
  await pending
  return [...cache.values()].filter(q=>q.time>now()-60000&&q.time<=now()+5000)
 }
}
export const sharedSpotBatch=createSpotBatch()
export async function marketTape(fetcher=fetch){
 const quotes=await sharedSpotBatch(fetcher)
 return symbols.flatMap(asset=>{
  const q=quotes.find(row=>row.asset===asset)
  return q&&typeof q.daily==='number'&&Number.isFinite(q.daily)?[{...q,daily:q.daily}]:[]
 })
}
