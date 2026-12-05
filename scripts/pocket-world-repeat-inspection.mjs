import {currentBitcoinMarket} from '../api/pocket/world-predictions.ts'

const market=await currentBitcoinMarket()
const url=new URL('/api/v1/trades/by-market/'+encodeURIComponent(market.ticker),'https://api.world.xyz')
url.searchParams.set('limit','250')
const response=await fetch(url,{headers:{'x-api-key':process.env.WORLD_API_KEY},redirect:'error'})
if(!response.ok)throw Error('World trades HTTP '+response.status)
const {trades}=await response.json()
const buys=trades.filter(t=>t.kind==='swap' && [market.up,market.down].includes(t.outputMint))
const endpoint=process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
let found=0
for(let start=0;start<Math.min(100,buys.length)&&found<2;start+=5){
  const batch=buys.slice(start,start+5)
  const r=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(12000),
    body:JSON.stringify(batch.map((t,id)=>({jsonrpc:'2.0',id,method:'getTransaction',params:[t.signature,{encoding:'json',maxSupportedTransactionVersion:1,commitment:'confirmed'}]})))})
  if(!r.ok)throw Error('RPC HTTP '+r.status)
  const rows=await r.json()
  for(const {id,result:tx} of rows){
    if(!tx?.meta||tx.meta.err)continue
    const payer=tx.transaction.message.accountKeys[0], trade=batch[id], meta=tx.meta
    const out=meta.postTokenBalances?.find(b=>b.owner===payer&&b.mint===trade.outputMint)
    const pre=out&&meta.preTokenBalances?.find(b=>b.accountIndex===out.accountIndex&&b.owner===payer&&b.mint===out.mint)
    if(!pre||BigInt(out.uiTokenAmount.amount)<=BigInt(pre.uiTokenAmount.amount))continue
    console.log(JSON.stringify({signature:trade.signature,side:trade.side,inputMint:trade.inputMint,previousOutcomeUnits:pre.uiTokenAmount.amount,creditedUnits:String(BigInt(out.uiTokenAmount.amount)-BigInt(pre.uiTokenAmount.amount)),accountLamportChange:meta.postBalances[out.accountIndex]-meta.preBalances[out.accountIndex],walletLamportDebit:meta.preBalances[0]-meta.postBalances[0],networkFee:meta.fee}))
    if(++found===2)break
  }
}
console.log(JSON.stringify({matchingRepeatBuys:found,market:market.ticker,buysReturned:buys.length}))
