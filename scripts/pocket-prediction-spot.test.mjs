import test from 'node:test'
import assert from 'node:assert/strict'
import {createPredictionSpot} from '../api/pocket/prediction-spot.ts'

const start=1798407000
function setup(){
 const state={now:start+90,k:0,c:0,kPrice:100,cPrice:100,history:'ok',calls:[],fail:false}
 const spot=createPredictionSpot(async url=>{
  state.calls.push(url)
  const kraken=url.includes('kraken')
  if(url.includes('OHLC')||url.includes('/candles')){
   if(state.history==='slow')return new Promise(()=>{})
   if(state.history==='broken')throw Error('network')
   const candles=[[start-180,0,0,0,99],[start,0,0,0,100],[start+60,0,0,0,101]]
   return Response.json(kraken?{result:{pair:candles}}:candles)
  }
  if(state.fail)throw Error('offline')
  return Response.json(kraken?{result:{pair:[[state.kPrice,2,state.now-state.k]]}}:
    {time:new Date((state.now-state.c)*1000),price:state.cPrice})
 },()=>state.now*1000)
 return {state,spot,read:()=>spot('HYPE',start,start+300)}
}
test('all symbols share reads across three windows, no currency or timestamp substitution',async()=>{
 const {spot,state}=setup()
 for(const symbol of ['BTC','ETH','SOL','XRP','HYPE','ZEC']){
  const rows=await Promise.all([300,900,3600].map(seconds=>spot(symbol,start,start+seconds)))
  for(const row of rows){
   assert.equal(row.status,'live')
   assert.deepEqual(row.points,[{time:start+59,price:100}])
  }
 }
 assert.equal(state.calls.length,24)
 await assert.rejects(spot('OTHER',start,start+300))
})
test('age overrides cache, gaps expire, future trades rejected, disagreement hides the price',async()=>{
 const {state,read}=setup()
 state.k=20;state.c=14
 assert.equal((await read()).status,'live')
 state.now+=2
 assert.equal((await read()).status,'delayed')
 state.now+=7;state.cPrice=110;state.c=state.k=0
 assert.equal((await read()).status,'sources-disagree')
 state.now+=6;state.k=-20;state.c=100
 assert.equal((await read()).status,'unavailable')
})
test('missing or slow candles cannot suppress an actual trade',async()=>{
 for(const status of ['broken','slow']){
  const {state,read}=setup()
  state.history=status
  const row=await read()
  assert.equal(row.last.time,state.now)
  assert.equal(row.status,'live')
  assert.deepEqual(row.points,[])
 }
})
test('failed reads retain actual timestamps, never revive a stale quote',async()=>{
 const {state,read}=setup()
 const row=await read()
 state.fail=true;state.now+=22
 const later=await read()
 assert.equal(later.status,'delayed')
 assert.deepEqual(later.last,row.last)
 state.now+=70
 assert.equal((await read()).last,null)
})
