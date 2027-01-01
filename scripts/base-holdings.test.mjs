import test from 'node:test'
import assert from 'node:assert/strict'
import {baseStockPortfolio as portfolio,cachedBaseHoldings} from '../api/pocket/base-stock-portfolio.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'

const baseStockPortfolio=(owner,deps)=>portfolio(owner,deps,false,async()=>[])
const wallet='0x'+'1'.repeat(40), asset={...baseStocks.NVDAc,symbol:'NVDAc'}
const owned={privyUserId:'me',chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletId:'id',circleWalletAddress:wallet}
const marks={[asset.address]:{usd:140,lastTradeAt:1000}}
const deps={link:async()=>owned,holdings:async()=>[{asset,units:50000000n,decimals:8}],
  prices:async()=>({live:marks,display:marks}),
  actions:async()=>[{ownerId:'me',action:'wallet.base-stock',status:'completed',id:'t1',metadata:{network:'base',walletAddress:wallet,stockAddress:asset.address,txHash:'0x'+'a'.repeat(64),filledStockUnits:'50000000',settledUsdcUnits:'50000000',settledAt:'12345',side:'buy'}}]}
test('Base holdings and verified buy basis',async()=>{
  const result=await baseStockPortfolio('me',deps)
  assert.equal(result.valueUsd,70)
  assert.equal(result.pnl?.usd,20)
  assert.equal(result.pnl?.percent,40)
})
test('missing basis or old prices suppress pnl',async()=>{
  for(const extra of [{actions:async()=>[]},{prices:async()=>({display:marks,live:{}})}]){
    const result=await baseStockPortfolio('me',{...deps,...extra})
    assert.equal(result.valueUsd,70)
    assert.equal(result.pnl,null)
  }
  await assert.rejects(baseStockPortfolio('someone else',deps),/Invalid Base wallet/)
})
test('deduplicate balance calls and expire after 30 seconds',async()=>{
  let count=0,time=0
  const read=cachedBaseHoldings(async()=>{count++;return []},()=>time)
  await Promise.all([read(wallet),read(wallet)])
  assert.equal(count,1)
  time=30000
  await read(wallet)
  assert.equal(count,2)
})
import {baseMarkets,baseStockFeed} from '../api/pocket/base-stock-prices.ts'

test('never reads balances from a different owner',async()=>{
  let calls=0
  await assert.rejects(baseStockPortfolio('other',{...deps,holdings:async()=>{calls++;return []}}),/Invalid Base wallet/)
  assert.equal(calls,0)
})
test('quotes share one request and exclude stale or missing market values',async()=>{
  let now=1700000000000,calls=0
  const a=asset.address
  const feed=baseStockFeed(async()=>{
    calls++
    if(calls>1)throw Error('offline')
    return Response.json({data:{type:'simple_token_price',attributes:{
      token_prices:{[a]:'140.92'},last_trade_timestamp:{[a]:'1700000000'},
      h24_price_change_percentage:{[a]:'-3.21'},h24_volume_usd:{[a]:'0'}
    }}})
  },()=>now)
  const read=()=>feed('test')
  const [items,current]=await Promise.all([baseMarkets(read,async()=>({})),read()])
  assert.equal(calls,Math.ceil(Object.keys(baseStocks).length/80))
  assert.equal(current.live[a].usd,140.92)
  assert.equal(items[0].change,-3.21)
  assert.equal(items[0].volume,0)
  assert.equal(items[1].usd,null)
  now+=61000
  assert.deepEqual((await read()).live,{})
  assert.equal((await baseMarkets(read,async()=>({})))[0].usd,140.92)
  now+=86400000
  assert.equal((await baseMarkets(read,async()=>({})))[0].usd,null)
})
test('holdings survive missing market data without inventing a value',async()=>{
  const result=await baseStockPortfolio('me',{...deps,prices:async()=>{throw Error('offline')}})
  assert.equal(result.positions[0].quantity,'0.5')
  assert.equal(result.valueUsd,null)
  assert.equal(result.pnl,null)
})

import {parseStockCandles} from '../api/pocket/base-stock-history.ts'
test('chart accepts only matching Base history in the requested window',()=>{
  const now=1700000000000
  const payload={meta:{base:{address:asset.address}},data:{attributes:{ohlcv_list:[
    [1699999900,1,2,3,4],[1699999800,1,2,3,3],[1699999800,1,2,3,3],[1699900000,0,0,0,3],[1700000010,1,2,3,4]
  ]}}}
  assert.deepEqual(parseStockCandles(payload,asset.address,'1D',now).points.map(p=>p.usd),[3,4])
  assert.throws(()=>parseStockCandles(payload,baseStocks.AAPLc.address,'1D',now))
})
test('token price applies to raw units, not adjusted shares',async()=>{
  const result=await baseStockPortfolio('me',{...deps,holdings:async()=>[{asset,units:50000000n,shares:51000000n,decimals:8}]})
  assert.equal(result.valueUsd,70)
  assert.equal(result.positions[0].shares,'0.51')
  assert.equal(result.positions[0].quantity,'0.5')
})
test('catalogue has unique Coinbase contracts and tickers',()=>{
  const values=Object.values(baseStocks)
  assert.equal(values.length,247)
  assert.equal(new Set(values.map(x=>x.address)).size,247)
  assert.ok(values.every(x=>/^0xb2[0-9a-f]{38}$/.test(x.address)&&x.decimals===8))
})

test('CoinGecko references never represent a live trade or include stale data',async()=>{
  const {parseReferences}=await import('../api/pocket/base-stock-prices.ts')
  const now=Date.now(),address=asset.address
  const data={[address]:{usd:100,last_updated_at:Math.floor(now/1000)}}
  const reference=parseReferences(data,[address],now)
  assert.deepEqual(parseReferences(data,[address],now+86400000),{})
  const items=await baseMarkets(async()=>({display:{},live:{}}),async()=>reference)
  assert.equal(items[0].usd,100)
  assert.equal(items[0].lastTradeAt,null)
  assert.equal(items[0].volume,null)
})

test('empty valid history is distinct from malformed provider responses',()=>{
 const payload=list=>({meta:{base:{address:asset.address}},data:{attributes:{ohlcv_list:list}}})
 const parse=list=>parseStockCandles(payload(list),asset.address,'1D',1700000000000)
 assert.deepEqual(parse([]).points,[])
 assert.equal(parse([]).complete,false)
 assert.throws(()=>parse([[null]]))
 assert.throws(()=>parse(undefined))
})
test('empty price batches, outages and recovery remain distinct',async()=>{
 let now=1700000000000,down=true
 const feed=baseStockFeed(async url=>down&&url.includes(asset.address)?new Response(null,{status:429}):
  Response.json({data:{type:'simple_token_price',attributes:{token_prices:{}}}}),()=>now)
 const read=()=>baseMarkets(()=>feed('mock'),async()=>({}))
 const items=await read()
 assert.equal(items[0].priceStatus,'unavailable')
 assert.equal(items[80].priceStatus,'no_recent_trade')
 assert.ok(items.every(q=>q.usd===null))
 down=false
 now+=61000
 assert.equal((await read())[0].priceStatus,'no_recent_trade')
})

test('Estimate only for a recent displayed price and verified matching basis',async()=>{
  const prices=async()=>({live:{},display:{[asset.address]:{usd:140,lastTradeAt:Date.now()-131000}}})
  const result=await baseStockPortfolio('me',{...deps,prices})
  assert.equal(result.pnl,null)
  assert.equal(result.estimatedPnl?.usd,20)
  assert.equal(result.positions[0].estimatedPnl?.percent,40)
  for(const extra of [{actions:async()=>[]},{holdings:async()=>[{asset,units:1n,decimals:8}]},{prices:async()=>({live:{},display:marks})}]){
    const missing=await baseStockPortfolio('me',{...deps,prices,...extra})
    assert.equal(missing.estimatedPnl,null)
    assert.equal(missing.positions[0].estimatedPnl,null)
  }
})

test('send removes proportional raw basis, incoming shares never create fictitious profit',async()=>{
 const movement={at:13000,txHash:'0x'+'e'.repeat(64),symbol:'NVDAc',quantity:'0.25',shares:'0.255',sender:wallet,direction:'out'}
 const run=(m,n)=>portfolio('me',{...deps,holdings:async()=>[{asset,units:n,decimals:8}]},false,async()=>[m])
 assert.equal((await run(movement,25000000n)).pnl.usd,10)
 const mixed=await run({...movement,direction:'in'},75000000n)
 assert.equal(mixed.pnl.usd,20)
 assert.equal(mixed.pnl.partial,true)
 assert.equal((await run(movement,30000000n)).pnl,null)
})
