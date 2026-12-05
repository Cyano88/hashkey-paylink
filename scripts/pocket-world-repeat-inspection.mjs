import {currentBitcoinMarket} from '../api/pocket/world-predictions.ts'

const market=await currentBitcoinMarket()
const usdc='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const options={headers:{'x-api-key':process.env.WORLD_API_KEY},redirect:'error',signal:AbortSignal.timeout(15000)}
const eventsResponse=await fetch('https://api.world.xyz/api/v1/events?seriesTicker=WXBTC60M&status=finalized&withNestedMarkets=true&limit=24',options)
if(!eventsResponse.ok)throw Error('World events HTTP '+eventsResponse.status)
const {events}=await eventsResponse.json()
const tickers=new Set([market.ticker,...events.flatMap(e=>e.markets??[]).filter(m=>m.openTime<Date.now()/1000).map(m=>m.ticker)])
const seen=new Set()
let found=0,checked=0,repeats=0
for(const ticker of tickers){
if(found>=2||checked>=250)break
const url=new URL('/api/v1/trades/by-market/'+encodeURIComponent(ticker),'https://api.world.xyz')
url.searchParams.set('limit','250')
const response=await fetch(url,{headers:{'x-api-key':process.env.WORLD_API_KEY},redirect:'error'})
if(!response.ok)throw Error('World trades HTTP '+response.status)
const {trades}=await response.json()
const buys=trades.filter(t=>t.kind==='swap' && ['buy_yes','buy_no'].includes(t.side) && !seen.has(t.signature))
const endpoint=process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
for(let start=0;start<buys.length&&found<2&&checked<250;start+=5){
  const batch=buys.slice(start,start+5)
  const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(12000),
    body:JSON.stringify(batch.map((t,id)=>({jsonrpc:'2.0',id,method:'getTransaction',params:[t.signature,{encoding:'json',maxSupportedTransactionVersion:1,commitment:'confirmed'}]})))})
  if(!r.ok)throw Error('RPC HTTP '+r.status)
  const rows=await r.json()
  if(!Array.isArray(rows)||rows.some(row=>row.error))throw Error('Transaction lookup incomplete.')
  checked+=rows.filter(row=>row.result).length
  for(const {id,result:tx} of rows){
    if(!tx?.meta||tx.meta.err)continue
    const payer=tx.transaction.message.accountKeys[0], trade=batch[id], meta=tx.meta
    const out=meta.postTokenBalances?.find(b=>b.owner===payer&&b.mint===trade.outputMint)
    const pre=out&&meta.preTokenBalances?.find(b=>b.accountIndex===out.accountIndex&&b.owner===payer&&b.mint===out.mint)
    if(!pre||BigInt(out.uiTokenAmount.amount)<=BigInt(pre.uiTokenAmount.amount))continue
    if(seen.has(trade.signature))continue
    seen.add(trade.signature)
    repeats++
    const net=balances=>(balances??[]).filter(b=>b.owner===payer&&b.mint===usdc).reduce((n,b)=>n+BigInt(b.uiTokenAmount.amount),0n)
    const usdcDebit=net(meta.preTokenBalances)-net(meta.postTokenBalances)
    if(process.argv.includes('--usdc') && usdcDebit<=0n)continue
    console.log(JSON.stringify({usdcDebit:String(usdcDebit),signature:trade.signature,side:trade.side,inputMint:trade.inputMint,previousOutcomeUnits:pre.uiTokenAmount.amount,creditedUnits:String(BigInt(out.uiTokenAmount.amount)-BigInt(pre.uiTokenAmount.amount)),accountLamportChange:meta.postBalances[out.accountIndex]-meta.preBalances[out.accountIndex],walletLamportDebit:meta.preBalances[0]-meta.postBalances[0],networkFee:meta.fee}))
    if(++found===2)break
  }
}
}
console.log(JSON.stringify({matchingRepeatBuys:found,checked,repeats}))
