import type {MarketTrade} from './polymarket-trade-receipt.js'
import type {Address} from 'viem'
export async function recentMarketActivity(wallet:Address,read=fetch){
 const url=new URL('https://data-api.polymarket.com/v2/activity')
 url.searchParams.set('user',wallet)
 url.searchParams.set('limit','100')
 const response=await read(url,{signal:AbortSignal.timeout(6500),redirect:'error',cache:'no-store'})
 if(!response.ok)throw Error('Activity unavailable')
 const body=await response.json()
 if(!Array.isArray(body?.data))throw Error('Invalid market history')
 return (body.data as unknown[]).flatMap((row:any,index:number)=>{
  if(row?.proxy_wallet?.toLowerCase()!==wallet.toLowerCase())throw Error('Incorrect market wallet')
  if(row.type!=='TRADE'&&row.type!=='REDEEM')return []
  const kind=row.type==='REDEEM'?'redeem':row.side==='BUY'?'buy':row.side==='SELL'?'sell':null
  if(!kind||!Number.isSafeInteger(row.timestamp)||row.timestamp<=0||
     typeof row.title!=='string'||!row.title.trim()||typeof row.outcome!=='string'||
     !/^0x[0-9a-f]{64}$/i.test(row.transaction_hash)||!Number.isFinite(row.usdc_size)||row.usdc_size<0||
     !Number.isFinite(row.size)||row.size<0)throw Error('Unexpected activity')
  return [{id:row.transaction_hash+':'+index,at:row.timestamp*1000,kind,title:row.title,
    condition:row.condition_id,asset:row.token_id,outcome:row.outcome,shares:row.size,usd:row.usdc_size,hash:row.transaction_hash}]
 })
}

// Remove a provider group only when every share in that exact transaction, market,
// token, side and outcome is accounted for by authenticated journal fills.
export function excludePostedTrades(rows:Awaited<ReturnType<typeof recentMarketActivity>>,posted:MarketTrade[]){
 const key=(hash:string,condition:string,asset:string,kind:string,outcome:string)=>JSON.stringify([hash.toLowerCase(),condition,asset,kind,outcome])
 const expected=new Map<string,bigint>(),seen=new Map<string,bigint>()
 for(const t of posted)for(const leg of t.legs){
  const k=key(leg.hash,t.condition,t.asset,t.kind,t.outcome)
  const [whole,part='']=leg.shares.split('.')
  expected.set(k,(expected.get(k)??0n)+BigInt(whole+part.padEnd(6,'0')))
 }
 const keys=rows.map(r=>{
  const k=key(r.hash,r.condition,r.asset,r.kind,r.outcome)
  const n=Math.round(r.shares*1e6)
  if(!Number.isSafeInteger(n)||n/1e6!==r.shares||n<=0)return
  seen.set(k,(seen.get(k)??0n)+BigInt(n))
  return k
 })
 return rows.filter((_,i)=>!keys[i]||expected.get(keys[i]!)!==seen.get(keys[i]!))
}
