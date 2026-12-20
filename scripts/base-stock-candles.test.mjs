import test from 'node:test'
import assert from 'node:assert/strict'
import {parseStockCandles,extendStockHistory,intervalPage} from '../api/pocket/base-stock-history.ts'

const now=1700000000000, address='0x'+'1'.repeat(40)
const parse=rows=>parseStockCandles({meta:{base:{address}},data:{attributes:{ohlcv_list:rows}}},address,'1D',now).points
test('chronological candles preserve the line price and exclude future trades',()=>{
 assert.deepEqual(parse([[1700000001,3,5,2,4],[1700000000,4,5,2,3],[1699999700,2,5,1,4]]),[
  {time:1699999700000,open:2,high:5,low:1,usd:4},
  {time:1700000000000,open:4,high:5,low:2,usd:3}
 ])
})
test('a valid close with an invalid wick stays line-only',()=>{
 for(const row of [[4,3,1,2],[3,5,3,2],[3,5,0,2],[3,NaN,1,2],[null,4,1,2]]){
  assert.deepEqual(parse([[1700000000,...row]]),[{time:now,usd:2}])
 }
})

test('volume is optional, with genuine zero distinct from missing',()=>{
 const read=v=>parse([[1700000000,2,4,1,3,v]])[0].volume
 assert.equal(read(0),0)
 assert.equal(read(3.25),3.25)
 for(const v of [-1,NaN,Infinity,null,undefined,'1'])assert.equal(read(v),undefined)
})

test('older USDC pools only supply earlier days, paged and cached',async()=>{
 const day=86400000,first=Date.UTC(2026,10,1)
 const history={address,range:'ALL',points:[{time:first,usd:20}],fetchedAt:first+day,source:'CoinGecko'}
 const pool='0x'+'2'.repeat(40)
 const markets={data:[{attributes:{address:pool,pool_created_at:new Date(first-185*day).toISOString()},relationships:{base_token:{data:{id:'base_'+address}},quote_token:{data:{id:'base_0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'}}}}]}
 let calls=0
 const result=await extendStockHistory(history,async path=>{
   calls++
   if(path.endsWith('/pools'))return markets
   assert.ok(path.startsWith('pools/'+pool+'/'))
   const until=Number(path.split('before_timestamp=')[1])
   const t=calls===2?first-180*day:first-185*day
   assert.equal(until,(calls===2?first:first-180*day)/1000-1)
   return {meta:{base:{address}},data:{attributes:{ohlcv_list:[[first/1000,3,4,2,3,1],[t/1000,4,5,3,4,8]]}}}
 })
 assert.equal(calls,3)
 assert.deepEqual(result.points.map(p=>p.time),[first-185*day,first-180*day,first])
 assert.equal(result.points.at(-1).usd,20)
 assert.equal(result.archivePartial,false)
 const hit=await extendStockHistory(history,async()=>{throw Error('unexpected fetch')})
 assert.deepEqual(hit,result)
})
test('provider failure retains newer prices without claiming complete history',async()=>{
 const h={address:'0x'+'5'.repeat(40),range:'ALL',points:[{time:now,usd:20}],fetchedAt:now}
 const result=await extendStockHistory(h,async()=>{throw Error('offline')})
 assert.equal(result.archivePartial,true)
 assert.deepEqual(result.points,h.points)
})

test('intraday pages keep the same resolution and exclude the adjacent boundary',async()=>{
 for(const [interval,minutes] of [['5m',5],['15m',15],['1h',60],['4h',240]]){
  let count=0
  const load=async path=>{
   count++
   const url=new URL('https://example.org/'+path)
   const agg=Number(url.searchParams.get('aggregate')),n=Number(url.searchParams.get('limit'))
   const step=minutes*60
   assert.equal(agg*(url.pathname.endsWith('hour')?60:1),minutes)
   assert.ok(n<=1000&&n>=120)
   const end=Math.floor(Number(url.searchParams.get('before_timestamp')||now/1000)/step)*step
   return {meta:{base:{address}},data:{attributes:{ohlcv_list:Array.from({length:n},(_,i)=>[end-i*step,3,4,2,3,1])}}}
  }
  const first=await intervalPage(address,interval,0,now,load)
  const older=await intervalPage(address,interval,first.before,now,load)
  assert.equal(first.points[0].time-older.points.at(-1).time,minutes*60000)
  assert.ok(older.before<first.before)
  await assert.rejects(intervalPage(address,interval,first.before-1,now,load))
  assert.equal(count,2)
 }
})
