import test from 'node:test'
import assert from 'node:assert/strict'
import {recentMarketActivity} from '../api/pocket/polymarket-history.ts'
import {quoteDetails} from '../api/pocket/polymarket-cash.ts'
const account='0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748'
const row={proxy_wallet:account,timestamp:1798240618,type:'TRADE',side:'BUY',size:2,usdc_size:1,title:'Bitcoin Up or Down',outcome:'Up',transaction_hash:'0x'+'1'.repeat(64)}
test('recent trades stay with the verified wallet, preserve fills and exclude unrelated rows',async()=>{
 const read=async url=>{
  assert.equal(url.pathname,'/v2/activity')
  assert.equal(url.searchParams.get('user'),account)
  return Response.json({data:[row,{...row,side:'SELL'},{...row,type:'REDEEM'},{...row,type:'TAKER_REBATE'}]})
 }
 const history=await recentMarketActivity(account,read)
 assert.deepEqual(history.map(r=>r.kind),['buy','sell','redeem'])
 assert.equal(new Set(history.map(r=>r.id)).size,3)
 await assert.rejects(recentMarketActivity(account,async()=>Response.json({data:[{...row,proxy_wallet:'wrong'}]})))
})
test('quote fees exclude swap impact and missing fields are not zero',()=>{
 const b={appFeeUsd:0,fillCostUsd:0.002,gasUsd:0.000833,swapImpactUsd:0.00302,minReceived:9.795178}
 const q={estToTokenBaseUnit:'9997739',estFeeBreakdown:b}
 assert.deepEqual(quoteDetails(q),{feeUsdUnits:'2833',minimumUnits:'9795178'})
 assert.deepEqual(quoteDetails({...q,estFeeBreakdown:{minReceived:11}}),{})
})
test('live public Polymarket activity feed',{skip:!process.env.LIVE_POLY_READ},async()=>{
 const rows=await recentMarketActivity(account)
 assert.ok(rows.every(r=>r.at>0&&r.usd>=0))
})
