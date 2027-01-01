import assert from 'node:assert/strict'
import {marketPulse,pulseMetrics,pulseCoinId} from '../api/pocket/market-pulse.js'
delete process.env.COINGECKO_PRO_API_KEY
await assert.rejects(marketPulse('BTC'))
process.env.COINGECKO_PRO_API_KEY='fixture'
for(const bad of ['__proto__','btc','BTC/ethereum', ['BTC'],null])await assert.rejects(marketPulse(bad),{status:400})
const now=Date.now()
let calls=0
const make=(n:number,step:number,price=100)=>Array.from({length:n+1},(_,i)=>[now-(n-i)*step,price+i] as [number,number])
globalThis.fetch=async(url,options)=>{
  calls++
  assert.equal((options?.headers as Record<string,string>)['x-cg-pro-api-key'],'fixture')
  assert.ok(!String(url).includes('fixture'))
  if(String(url).includes('/ripple/'))return new Response('',{status:429})
  const weekly=String(url).includes('days=7')
  if(String(url).includes('/solana/')&&weekly)return new Response('',{status:503})
  const prices=weekly?make(168,3600000):make(288,300000)
  if(String(url).includes('/ethereum/'))prices.forEach(p=>p[0]-=3600000)
  if(String(url).includes('/rwas/anthropic/market_chart?days='))return Response.json({tokenized_prices:prices,tokenized_total_volumes:prices.map(([t,p])=>[t,p*20])})
  return Response.json({prices,total_volumes:prices.map(([t,p])=>[t,p*20])})
}
const [a]=await Promise.all(Array.from({length:25},()=>marketPulse('BTC')))
assert.equal(calls,2)
assert.equal(a.typical,1)
assert.equal(a.volatility,'Low')
assert.equal(a.five,(388/387-1)*100)
assert.equal(a.hourly,(388/376-1)*100)
assert.equal(a.daily,288)
assert.equal(a.volume,7760)
assert.equal(a.volumeChange,288)
assert.equal(a.week.length,169)
assert.equal((await marketPulse('SOL')).week.length,0)
await assert.rejects(marketPulse('ETH'))
await assert.rejects(marketPulse('XRP'))
await assert.rejects(marketPulse('XRP'))
assert.equal(calls,8)
assert.equal(pulseMetrics(make(10,300000)).volatility,null)
assert.equal(pulseMetrics(make(10,300000)).typical,null)
const flat=make(288,300000).map(([t])=>[t,10] as [number,number])
assert.equal(pulseMetrics(flat).volatility,'Moderate')
flat[287][1]=11
assert.equal(pulseMetrics(flat).volatility,'High')
console.log('PASS access, inputs, provider failures, freshness, concurrency, changes, volume, median and volatility')

assert.equal(pulseCoinId('ANT'),undefined)
const ant=await marketPulse('ANT')
assert.equal(ant.instrument,'tokenized-stock')
assert.equal(ant.week.length,169)
assert.equal(ant.volume,7760)
assert.equal(ant.five,a.five)
console.log('PASS ANT stock history and crypto stream isolation')
