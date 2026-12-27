import test from 'node:test'
import assert from 'node:assert/strict'
import {checkDepth,reservations,validCheck} from '../api/pocket/polymarket-order-check.ts'
const wallet='0x'+'1'.repeat(40),condition='0x'+'2'.repeat(64),now=1798366200000
const input={ticker:'PMBTC5M-1798366200',side:'BUY',outcome:'Up',shares:'10000000'}
const meta={v:'v2',c:condition,ao:true,mos:5,mts:0.01,t:[{o:'Down',t:'12'},{o:'Up',t:'11'}],fd:{e:1,to:true,r:0.05}}
const book={version:'v2',timestamp:String(now),min_order_size:'5',tick_size:'0.01',asset_id:'11',market:condition,neg_risk:false,
 asks:[{price:'0.6',size:'10'},{price:'0.5',size:'5'}],bids:[{price:'0.4',size:'5'},{price:'0.45',size:'5'}]}
const depth=(change={},b={},m={})=>checkDepth({...input,...change},async u=>Response.json(u.includes('/book?')?{...book,...b}:{...meta,...m}),async()=>({asset:'11',other:'12',minimum:5,condition,closesAt:now/1000+60}),()=>now)
test('buy walks asks, respects tick, and bounds cost including exchange fee',async()=>{
 const x=await depth()
 assert.equal(x.estimatedValue,'5622500')
 assert.equal(x.estimatedFee,'122500')
 assert.equal(x.required,'6120000')
 assert.equal(x.limit,'600000')
})
test('sell walks bids and deducts taker cost from proceeds, not shares',async()=>{
 const x=await depth({side:'SELL'})
 assert.equal(x.estimatedValue,'4128125')
 assert.equal(x.required,'10000000')
 assert.equal(x.limit,'400000')
})
test('reject stale and crossed books, missing volume, invalid tick, wrong outcome, changed exchange or market',async()=>{
 for(const b of [{timestamp:String(now-6000)},{asks:[]},{asset_id:'12'},{market:'other'},{tick_size:'0.025'},{min_order_size:6},{neg_risk:true},{bids:[{price:'0.51',size:'20'}]}])await assert.rejects(depth({},b))
 for(const m of [{ao:false},{t:[]},{fd:{r:1}},{v:'v1'}])await assert.rejects(depth({},{},m))
 await assert.rejects(depth({side:'SELL'},{bids:[{price:'0.4',size:'9'}]}))
 for(const i of [{shares:'4000000'},{shares:'11111111'},{outcome:'Down'},{side:'BID'},{wallet}])await assert.rejects(depth(i))
 assert.equal(validCheck({...input,price:'0.9'}),false)
})
const row={id:'one',asset_id:'11',maker_address:wallet,status:'LIVE',order_type:'GTC',original_size:'12.1',size_matched:'2.1',side:'SELL',price:'0.5'}
test('coarser book after a tick change is fine only at compatible prices',async()=>{
 const quote=await depth({}, {}, {mts:0.001})
 assert.equal(quote.limit,'600000')
 await assert.rejects(depth({side:'SELL'},{tick_size:'0.1'}))
 await assert.rejects(depth({},{asks:[{price:'0.501',size:'10'}]},{mts:0.001}))
})
test('reserves only matching outcome shares and unfilled buy principal across pages',async()=>{
 const page=async cursor=>cursor==='MA=='?{data:[row],next_cursor:'2'}:{data:[{...row,id:'two',asset_id:'12'},{...row,id:'three',side:'BUY'}],next_cursor:'LTE='}
 assert.equal(await reservations(wallet,'11','SELL',page),10000000n)
 assert.equal(await reservations(wallet,'11','BUY',page),5000000n)
})
test('wrong wallet, pending match, duplicate orders and cursor loops fail closed',async()=>{
 for(const rows of [[{...row,maker_address:'0x'+'3'.repeat(40)}],[{...row,status:'MATCHED'}],[row,row]])await assert.rejects(reservations(wallet,'11','SELL',async()=>({data:rows,next_cursor:'LTE='})))
 await assert.rejects(reservations(wallet,'11','BUY',async()=>({data:[],next_cursor:'MA=='})))
})
