import {test} from 'node:test'
import assert from 'node:assert/strict'
import {orderResolver,intervals,loadBoard,marketView,boardReader} from '../api/pocket/polymarket-board.ts'
const now=Date.now(),i=intervals(now)[12],conditionId='0x'+'1'.repeat(64)
function read(overrides={},book={}){
  const row={slug:i.slug,version:'v2',active:true,closed:false,acceptingOrders:true,conditionId,
    eventStartTime:new Date(i.opensAt*1000).toISOString(),endDate:new Date(i.closesAt*1000).toISOString(),
    positionIds:['1','2'],outcomes:'["Down","Up"]',orderMinSize:5,description:'rules',question:'question',
    events:[{slug:i.slug,eventMetadata:{priceToBeat:100}}],...overrides}
  return async(url,init)=>Response.json(url.includes('/markets?')?[row]:
    JSON.parse(init.body).map(({token_id})=>({asset_id:token_id,market:conditionId,timestamp:String(now),
      asks:[{price:'0.96',size:'2'},{price:token_id==='1'?'0.31':'0.70',size:'3'}],...book})))
}
test('maps outcomes by label and uses lowest valid asks',async()=>{
  const [m]=await loadBoard(read(),()=>now)
  assert.deepEqual([m.yesAsk,m.noAsk,m.target,m.minimumShares],['0.7','0.31','100',5])
  const get=async()=>[m]
  const result=await marketView({view:'markets'},get)
  assert.equal(result.cards[0].ticker,i.ticker)
  const q={view:'detail',series:i.series,contract:i.ticker}
  assert.equal((await marketView(q,get)).rules,'rules')
  await assert.rejects(marketView({...q,contract:i.ticker+'0'},get),{status:409})
  await assert.rejects(marketView({...q,units:'123'},get),{status:400})
})
test('stale, mismatched and empty books are paused',async()=>{
  for(const b of [{timestamp:String(now-18000)},{market:'wrong'},{asks:[]}]){
    const [m]=await loadBoard(read({},b),()=>now)
    assert.ok(m.paused&&!m.yesAsk&&!m.noAsk)
  }
})
test('no substitution for stale intervals, invalid IDs or ambiguous outcomes',async()=>{
  for(const x of [{version:'v1'},{closed:true},{positionIds:['1','1']},{outcomes:'["Yes","No"]'},{endDate:'bad'}])
    await assert.rejects(loadBoard(read(x),()=>now))
})
test('coalesces concurrent calls and never reuses expired interval',async()=>{
  let calls=0,t=299999
  const get=boardReader(async()=>{calls++;return [{closesAt:600}]},()=>t)
  await Promise.all([get(),get(),get()])
  assert.equal(calls,1)
  t++
  await get()
  assert.equal(calls,2)
})
test('public read smoke',{skip:!process.env.LIVE_POLY_READ},async()=>{
  const data=await loadBoard()
  assert.ok(data.some(m=>m.yesAsk&&m.noAsk&&m.target))
})

test('immediate orders resolve just one current market, coalesce reads and refuse stale or paused rounds',async()=>{
 let count=0,at=now
 const resolve=orderResolver(async url=>{
  count++
  assert.equal(new URL(url).searchParams.getAll('slug').join(),i.slug)
  return read()(url)
 },()=>at)
 const [up,down]=await Promise.all([resolve(i.ticker,'Up'),resolve(i.ticker,'Down')])
 assert.deepEqual([up.asset,down.asset,count],['2','1',1])
 at=i.closesAt*1000
 await assert.rejects(resolve(i.ticker,'Up'))
 await assert.rejects(orderResolver(read({acceptingOrders:false}),()=>now)(i.ticker,'Up'))
})
