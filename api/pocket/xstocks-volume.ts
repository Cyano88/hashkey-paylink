import type { Request, Response } from 'express'

// Map by provider ID and symbol. Global token volume is only a discovery signal.
const featured = new Map([
  ['apple-xstock','AAPLx'], ['nvidia-xstock','NVDAx'], ['tesla-xstock','TSLAx'],
  ['microsoft-xstock','MSFTx'], ['alphabet-xstock','GOOGLx'], ['amazon-xstock','AMZNx'],
  ['meta-xstock','METAx'], ['sp500-xstock','SPYx']
])
const ttl = 300_000
type Rank = {symbol:string; volume:number; observedAt:number}
export function rankStocks(data:unknown, now:number):Rank[] {
  const rows = new Map<string,Rank>()
  if (!Array.isArray(data)) return []
  for (const item of data) {
    const symbol = featured.get(item?.id)
    if (!symbol || symbol.toLowerCase() !== item.symbol) continue
    const observedAt = Date.parse(item.last_updated)
    const volume = item.total_volume
    if (!Number.isFinite(volume) || volume <= 0 || !Number.isFinite(observedAt) ||
        observedAt > now+30_000 || now-observedAt >= 3*ttl) continue
    if ((rows.get(symbol)?.observedAt ?? 0) < observedAt) rows.set(symbol,{symbol,volume,observedAt})
  }
  return [...rows.values()].sort((a,b)=>b.volume-a.volume)
}
let cached:Rank[] = []
let next = 0
let pending:Promise<void>|undefined
export async function stockVolumes(fetcher=fetch, now=Date.now()) {
  const key = process.env.COINGECKO_PRO_API_KEY?.trim()
  if (!pending && now >= next && key) {
    next = now+60_000
    pending = (async()=>{
      const query = new URLSearchParams({vs_currency:'usd',ids:[...featured.keys()].join(',')})
      const response = await fetcher('https://pro-api.coingecko.com/api/v3/coins/markets?'+query,{
        headers:{'x-cg-pro-api-key':key},signal:AbortSignal.timeout(5000),redirect:'error'
      })
      if (!response.ok) return
      const rows = rankStocks(await response.json(),now)
      if (rows.length >= 2) {cached=rows; next=now+ttl}
    })().catch(()=>{}).finally(()=>{pending=undefined})
  }
  await pending
  return cached.filter(row=>now-row.observedAt<3*ttl)
}
export default async function handler(_req:Request,res:Response) {
  const rows = await stockVolumes()
  res.setHeader('Cache-Control','public, max-age=30')
  return res.json({rows:rows.length>=2?rows:[]})
}
