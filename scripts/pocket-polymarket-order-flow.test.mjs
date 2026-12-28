import test from 'node:test'
import assert from 'node:assert/strict'
import {Wallet} from 'ethers'
import {checkDepth} from '../api/pocket/polymarket-order-check.ts'


const wallet=Wallet.createRandom(),deposit=Wallet.createRandom().address
const now=1798366200000
const ticker='PMBTC5M-1798366200'
const token='564415250427739871976042934844437190177183087045301963373962590526336139264'
const condition='0x'+'3'.repeat(64)
const meta={v:'v2',c:condition,ao:true,mos:5,mts:0.01,t:[{o:'Down',t:'12'},{o:'Up',t:token}],fd:{e:1,to:true,r:0.05}}
const book={version:'v2',timestamp:String(now),min_order_size:'5',tick_size:'0.01',asset_id:token,market:condition,neg_risk:false,
 asks:[{price:'0.52',size:'50'}],bids:[{price:'0.51',size:'50'}]}
async function review(side,changes={},at=now,levels={}){
 const input={ticker,side,outcome:'Up',...(side==='BUY'?{spend:'10000000'}:{shares:'10000000'}),...changes}
 const depth=await checkDepth(input,async u=>Response.json(u.includes('/book?')?{...book,...levels,timestamp:String(at)}:meta),async()=>({asset:token,other:'12',condition,minimum:5,closesAt:now/1000+300}),()=>at)
 return {state:'review',reason:'checked',depth}
}
import {marketOrders} from '../api/pocket/polymarket-order-flow.ts'
const account={id:'alice',walletId:'abc',address:wallet.address,deposit}
async function fixture(side='BUY',tolerance,builderCode,device){
 const rows=new Map(),posts=[]
 const input={ticker,side,outcome:'Up',...(side==='BUY'?{spend:'10000000'}:{shares:'10000000'})}
 const db={pending:async scope=>[...rows].filter(([k,row])=>k.startsWith('pocket:pm-order:1:'+scope+':')&&row.status.state==='checking').map(([k])=>k.split(':').pop()),read:async k=>structuredClone(rows.get(k)),update:async(k,f)=>{
  const value=JSON.parse(JSON.stringify(f(rows.get(k))))
  rows.set(k,value)
  return value
 }}
 const state={time:now}
 const services={device,builderCode,settle:async(_,fills)=>{
  const gross=fills.reduce((sum,f)=>sum+BigInt(f.price)*BigInt(f.shares),0n)/1000000n
  return {grossUnits:String(gross),feeUnits:'10000',netUnits:String(gross+(side==='BUY'?10000n:-10000n))}
 },eligible:async()=>true,approve:async(t,id)=>t==='valid'&&id==='alice',review:()=>review(side),
  post:async body=>{posts.push(body);throw Error('response lost')},
  order:async()=>null,trades:async()=>null}
 const open=(w=account)=>marketOrders(w,services,db,()=>state.time)
 const api=open(),{id,depth}=await api.review(input,tolerance,true,device)
 async function sign(){
  const {domain,types:{Order,TypedDataSign},message}=await api.authorize(id,'valid')
  return wallet.signTypedData(domain,{Order,TypedDataSign},message)
 }
 const env=JSON.parse([...rows.values()][0].packed)
 const common={side,asset_id:token,market:condition,maker_address:deposit}
 const order={...common,id:env.orderHash,order_type:'FOK',status:'MATCHED',size_matched:side==='BUY'?'19.2307':'10'}
 const fill={...common,taker_order_id:order.id,id:'first',price:side==='BUY'?'0.52':'0.51',size:order.size_matched,
  trader_side:'TAKER',status:'CONFIRMED',transaction_hash:'0x'+'a'.repeat(64)}
 return {depth,api,id,open,state,services,sign,posts,rows,order,fill}
}
for(const side of ['BUY','SELL']){
 test(side+' double submission, lost response, restart, matching confirmed fill',async()=>{
  const {api,id,open,sign,posts,services,order,fill,rows,state}=await fixture(side)
  const signature=await sign()
  await Promise.all(Array.from({length:6},()=>open().submit(id,signature)))
  assert.equal(posts.length,1)
  assert.equal(posts[0].order.side,side)
  assert.ok(!JSON.stringify([...rows.values()]).includes(signature))
  assert.equal((await api.cancel(id)).state,'checking')
  assert.equal((await open().status(id)).state,'checking')
  services.order=async hash=>hash===order.id?order:null
  for(const change of [{asset_id:'12'},{side:'other'},{market:'wrong'},{transaction_hash:''},{status:'MINED'},{size:'1'},{maker_address:wallet.address},{taker_order_id:'other'}]){
   services.trades=async()=>({data:[{...fill,...change}],next_cursor:'LTE='})
   assert.equal((await open().status(id)).state,'checking')
  }
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  state.time+=600000
  assert.deepEqual(await open({...account,id:'another'}).recover(),{items:[]})
  assert.deepEqual(await open().recover(),{items:[{id,state:'confirmed'}]})
  assert.deepEqual(await open().recover(),{items:[]})
  assert.equal((await open().status(id)).state,'confirmed')
  assert.equal((await api.submit(id,signature)).state,'confirmed')
  assert.equal(posts.length,1)
 })
 test(side+' cancellation and wrong identity cannot post',async()=>{
  const {api,id,open,sign,posts}=await fixture(side)
  await assert.rejects(api.authorize(id,'invalid'))
  await assert.rejects(open({...account,id:'bob'}).status(id))
  const signature=await sign()
  await assert.rejects(sign())
  await api.cancel(id)
  assert.equal((await api.submit(id,signature)).state,'cancelled')
  assert.equal(posts.length,0)
 })
 test(side+' eligibility revoked, insufficient balance and stale approval',async()=>{
  const {api,id,services,sign,state,posts}=await fixture(side)
  const sig=await sign()
  services.eligible=async()=>false
  await assert.rejects(api.submit(id,sig))
  services.eligible=async()=>true
  services.review=async()=>({...await review(side),reason:'insufficient'})
  await assert.rejects(api.submit(id,sig))
  state.time+=91000
  assert.equal((await api.submit(id,sig)).state,'expired')
  assert.equal(posts.length,0)
 })
}
test('duplicate fills and repeated cursors cannot settle, mixed final outcomes stay partial',async()=>{
 const {api,id,services,sign,order,fill}=await fixture('SELL')
 await api.submit(id,await sign())
 services.order=async()=>order
 fill.size='5'
 services.trades=async()=>({data:[fill,fill],next_cursor:'LTE='})
 assert.equal((await api.status(id)).state,'checking')
 services.trades=async()=>({data:[],next_cursor:'MA=='})
 assert.equal((await api.status(id)).state,'checking')
 services.trades=async (market,asset,c)=>c==='MA=='?{data:[fill],next_cursor:'second'}:{data:[{...fill,id:'second',status:'FAILED'}],next_cursor:'LTE='}
 const result=await api.status(id)
 assert.equal(result.state,'partial')
 assert.equal(result.fills.length,1)
})

test('missing permissions do not create a signable order',async()=>{
 const {api,services,rows}=await fixture('BUY')
 services.review=async()=>({...await review('BUY'),reason:'approval'})
 const before=rows.size
 assert.deepEqual(await api.review({ticker,outcome:'Up',side:'BUY',spend:'10000000'}),{state:'permissionRequired',side:'BUY'})
 assert.equal(rows.size,before)
})

import {tradeRow} from '../api/pocket/polymarket-trade-receipt.ts'
import {marketEvents,mergeMarketEvents,marketNotice} from '../api/pocket/polymarket-activity.ts'
import {excludePostedTrades} from '../api/pocket/polymarket-history.ts'
for(const side of ['BUY','SELL'])test(side+' split settlement produces one stable receipt and notification, excludes failed legs',async()=>{
 const {api,id,services,sign,order,fill}=await fixture(side)
 await api.submit(id,await sign())
 assert.equal(await api.receipt(id),undefined)
 services.order=async()=>order
 const second='0x'+'b'.repeat(64)
 const failed=side==='BUY'?'13.2307':'4'
 services.trades=async()=>({data:[
  {...fill,size:'2'},{...fill,id:'2',size:'1'},{...fill,id:'3',size:'3',transaction_hash:second},
  {...fill,id:'4',size:failed,status:'FAILED'}],next_cursor:'LTE='})
 assert.equal((await api.status(id)).state,'partial')
 const receipt=await api.receipt(id)
 assert.equal(receipt.shares,'6')
 assert.equal(receipt.gross,side==='BUY'?'3.12':'3.06')
 assert.deepEqual(receipt.hashes,[fill.transaction_hash,second])
 assert.equal(receipt.partial,true)
 const row=tradeRow(receipt)
 assert.equal(row.eventId,'polymarket:order:'+order.id)
 const events=marketEvents()
 events.rows.push(row)
 assert.deepEqual(mergeMarketEvents([row],events),[])
 assert.deepEqual(mergeMarketEvents([],events),[])
 assert.deepEqual(events.rows,[row])
 const notice=marketNotice(row)
 assert.equal(notice.path,"/services/predictions/portfolio?tab=activity")
 assert.match(notice.body,/6 shares/)
 assert.equal(notice.tag,marketNotice(tradeRow(await api.receipt(id))).tag)
 const common={kind:side.toLowerCase(),outcome:'Up',asset:token,condition,hash:fill.transaction_hash}
 const unrelated={...common,asset:'other',shares:3}
 const legs=[{...common,shares:1},{...common,shares:2},{...common,shares:3,hash:second}]
 assert.deepEqual(excludePostedTrades([...legs,unrelated],[receipt]),[unrelated])
 assert.deepEqual(excludePostedTrades([legs[0]],[receipt]),[legs[0]])
})

test('delayed finality survives restart without another exchange fetch or an early receipt',async()=>{
 const {api,open,id,sign,services,order,fill}=await fixture('SELL')
 await api.submit(id,await sign())
 let reads=0
 services.order=async()=>{reads++;return order}
 services.trades=async()=>({data:[fill],next_cursor:'LTE='})
 const verify=services.settle
 services.settle=async()=>{throw Error('not finalized')}
 assert.equal((await api.status(id)).state,'checking')
 assert.equal(await api.receipt(id),undefined)
 services.settle=verify
 assert.equal((await open().status(id)).state,'confirmed')
 assert.equal(reads,1)
 const receipt=await api.receipt(id)
 assert.equal(receipt.net,'5.09')
 assert.equal(receipt.fee,'0.01')
 assert.equal(tradeRow(receipt).amount,'5.09')
})

for(const side of ['BUY','SELL']){
 test(side+' only the opted-in review accepts one adverse tick within 2 percent',async()=>{
  for(const move of [1,2]){
   const {api,id,sign,posts,services,depth}=await fixture(side,200)
   const buy=side==='BUY'
   assert.equal(depth.limit,buy?'530000':'500000')
   assert.equal(depth.minimumReceived,buy?'18867900':'4875000')
   const sig=await sign()
   services.review=()=>review(side,{},now,buy?{asks:[{price:move===1?'0.53':'0.54',size:'50'}]}:{bids:[{price:move===1?'0.50':'0.49',size:'50'}]})
   const result=await api.submit(id,sig)
   assert.equal(result.state,move===1?'checking':'expired')
   if(move===2)assert.equal(result.reason,'price')
   assert.equal(posts.length,move===1?1:0)
  }
 })
}
test('price bounds respect size, rounding, tick and legacy limits',async()=>{
 const {boundedDepth}=await import('../api/pocket/polymarket-order-flow.ts')
 const d=(await review('BUY',{spend:'2600000'})).depth
 assert.equal(boundedDepth(d).limit,'520000')
 assert.equal((await fixture('BUY')).depth.limit,'520000')
 for(const p of ['0.45','0.50','0.52','0.99']){
  const {depth}=await review('BUY',{},now,{bids:[],asks:[{price:p,size:'100'}]})
  const limit=boundedDepth(depth)
  assert.ok(BigInt(limit.limit)<1000000n)
  assert.ok(BigInt(limit.makerAmount)*100000000n<=BigInt(limit.takerAmount)*BigInt(depth.limit)*102n)
 }
})

for(const side of ['BUY','SELL']){
 test(side+' closed round with missing acknowledgment stays recoverable and never reposts',async()=>{
  const {api,id,open,sign,posts,services,order,fill,state}=await fixture(side)
  await api.submit(id,await sign())
  state.time+=299999
  assert.equal((await api.status(id)).state,'checking')
  state.time++
  assert.equal((await api.status(id)).state,'unverified')
  services.order=async()=>{throw Error('lookup unavailable')}
  assert.deepEqual(await open().recover(),{items:[{id,state:'unverified'}]})
  assert.equal(await api.receipt(id),undefined)
  services.order=async()=>order
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  const settle=services.settle
  services.settle=async()=>{throw Error('settlement delayed')}
  assert.equal((await open().status(id)).state,'checking')
  services.settle=settle
  assert.equal((await open().status(id)).state,'confirmed')
  assert.deepEqual(await open().recover(),{items:[]})
  assert.equal(posts.length,1)
 })
}

for(const side of ['BUY','SELL'])test(side+' explicit refusal survives restart and never posts twice',async()=>{
 const {id,open,sign,services}=await fixture(side)
 let calls=0
 services.post=async()=>{calls++;return 'rejected'}
 const sig=await sign()
 assert.equal((await open().submit(id,sig)).state,'rejected')
 assert.equal((await open().submit(id,sig)).state,'rejected')
 assert.equal((await open().status(id)).state,'rejected')
 assert.equal(calls,1)
})

for(const side of ['BUY','SELL'])test(side+' attribution binds review, signature and submission across config rotation',async()=>{
 let code='0x'+'a'.repeat(64)
 const {id,open,sign,services}=await fixture(side,200,()=>code)
 const expected=code
 code='0x'+'b'.repeat(64)
 let sent
 services.post=async body=>{sent=body.order.builder}
 await open().submit(id,await sign())
 assert.equal(sent,expected)
 for(const invalid of [undefined,'0x123','0x'+'0'.repeat(64)])await assert.rejects(fixture(side,200,()=>invalid))
})

// Model a phone receiving an authorized order and losing connectivity on either side of the send.
// No real device, credentials or CLOB connection. A client report must never settle a trade.
for(const side of ['BUY','SELL'])for(const delivered of [false,true]){
 test(side+' phone disconnect '+(delivered?'after':'before')+' simulated venue submission never triggers replay',async()=>{
  const {id,sign,open,services,state,order,fill}=await fixture(side,undefined,()=>'0x'+'1'.repeat(64))
  let handoffs=0,requests=0
  services.post=async()=>{
   handoffs++
   if(delivered)requests++
   throw Error('device offline')
  }
  const signature=await sign()
  assert.equal((await open().submit(id,signature)).state,'checking')
  assert.equal((await open().submit(id,signature)).state,'checking')
  assert.equal((await open().status(id)).state,'checking')
  state.time+=600000
  assert.equal((await open().status(id)).state,'unverified')
  if(delivered){
   services.order=async hash=>hash===order.id?order:null
   services.trades=async()=>({data:[fill],next_cursor:'LTE='})
   assert.equal((await open().status(id)).state,'confirmed')
  }
  await open().submit(id,signature)
  assert.equal(handoffs,1)
  assert.equal(requests,Number(delivered))
 })
}

for(const side of ['BUY','SELL']){
 test(side+' recovery wins before the atomic claim and prevents a delayed request from posting',async()=>{
  const {id,open,sign,services,posts}=await fixture(side)
  const sig=await sign()
  let resume,entered
  const started=new Promise(resolve=>{entered=resolve})
  const gate=new Promise(resolve=>{resume=resolve})
  const read=services.review
  services.review=async input=>{entered();await gate;return read(input)}
  const delayed=open().submit(id,sig)
  await started
  assert.equal((await open().status(id)).state,'signing')
  const cancellation=await open().cancel(id)
  resume()
  assert.equal(cancellation.state,'cancelled')
  assert.equal((await delayed).state,'cancelled')
  assert.equal((await open().submit(id,sig)).state,'cancelled')
  assert.equal(posts.length,0)
 })
 test(side+' recovery loses to a concurrent claim and cannot erase a fill',async()=>{
  const {id,open,sign,services,order,fill,posts}=await fixture(side)
  const sig=await sign()
  assert.equal((await open().status(id)).state,'signing')
  await open().submit(id,sig)
  assert.equal((await open().cancel(id)).state,'checking')
  services.order=async()=>order
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  assert.equal((await open().status(id)).state,'confirmed')
  assert.equal((await open().cancel(id)).state,'confirmed')
  assert.equal(posts.length,1)
 })
}

for(const side of ['BUY','SELL']){
 test(side+' late refusal cannot erase persisted fills awaiting settlement',async()=>{
  const {id,open,sign,services,order,fill}=await fixture(side)
  let release,entered
  const sent=new Promise(resolve=>{entered=resolve})
  const reply=new Promise(resolve=>{release=resolve})
  const settle=services.settle
  services.post=async()=>{entered();return reply}
  services.order=async()=>order
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  services.settle=async()=>{throw Error('delayed finality')}
  const posting=open().submit(id,await sign())
  await sent
  const status=await open().status(id)
  release('rejected')
  const result=await posting
  assert.equal(status.state,'checking')
  assert.equal(result.state,'checking')
  services.order=async()=>{throw Error('lookup unavailable')}
  services.settle=settle
  assert.equal((await open().status(id)).state,'confirmed')
 })
 test(side+' duplicate response and missing lookup preserve the original order for late recovery',async()=>{
  const {id,open,sign,services,order,fill}=await fixture(side)
  let posts=0
  services.post=async(_body,_deadline,observe)=>{posts++;observe(400,'duplicate')}
  services.order=async()=>{throw Error('Order status unavailable.')}
  const signature=await sign()
  assert.equal((await open().submit(id,signature)).state,'checking')
  assert.equal((await open().status(id)).state,'checking')
  assert.equal((await open().submit(id,signature)).state,'checking')
  services.order=async hash=>hash===order.id?order:null
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  assert.equal((await open().status(id)).state,'confirmed')
  assert.equal(posts,1)
 })
}

for(const side of ['BUY','SELL']){
 test(side+' hands off once after verified signature and never sends a second server order',async()=>{
  const {id,open,sign,services,order,fill,posts,rows}=await fixture(side,200,()=>'0x'+'1'.repeat(64),true)
  const signature=await sign()
  const replies=await Promise.all(Array.from({length:6},()=>open().submit(id,signature)))
  const permits=replies.filter(r=>r.state==='handoff')
  assert.equal(permits.length,1)
  assert.deepEqual(Object.keys(permits[0]).sort(),['deadline','orderHash','state'])
  assert.equal(permits[0].orderHash,order.id)
  assert.ok(permits[0].deadline>now&&permits[0].deadline<=now+6000)
  assert.equal(posts.length,0)
  assert.ok(!JSON.stringify([...rows.values()]).includes(signature))
  assert.equal((await open().submit(id,signature)).state,'checking')
  assert.equal((await open().cancel(id)).state,'checking')
  services.order=async()=>order
  services.trades=async()=>({data:[fill],next_cursor:'LTE='})
  assert.equal((await open().status(id)).state,'confirmed')
 })
 test(side+' device route change fails closed and never falls back to a backend POST',async()=>{
  const {id,open,sign,services,posts}=await fixture(side,200,()=>'0x'+'1'.repeat(64),true)
  const signature=await sign()
  services.eligible=async()=>false
  await assert.rejects(open().submit(id,signature))
  services.eligible=async()=>true
  services.device=false
  assert.equal((await open().submit(id,signature)).state,'expired')
  assert.equal(posts.length,0)
 })
}

test('an expired market with a lost venue response recovers the exact fill once without a second submission',async()=>{
 const {api,services,state,id,sign,posts,open}=await fixture()
 await api.submit(id,await sign())
 services.order=async()=>{throw Error('Order status unavailable')}
 state.time+=600000
 assert.equal((await api.status(id)).state,'unverified')
 let reads=0
 services.recoverFill=async env=>{
  reads++
  return {state:'confirmed',fills:[{id:env.orderHash,shares:'20000000',price:'500000',transaction:'0x'+'a'.repeat(64)}],
    settlement:{grossUnits:'10000000',feeUnits:'10000',netUnits:'10010000'}}
 }
 const reopened=open()
 await reopened.recover()
 assert.equal((await reopened.status(id)).state,'confirmed')
 assert.equal((await reopened.receipt(id)).net,'10.01')
 assert.equal(reads,1)
 assert.equal(posts.length,1)
})

for(const side of ['BUY','SELL']){
 test(side+' bounded device trade requires exact signature without a separate Pocket proof',async()=>{
  const {api,id,services,posts}=await fixture(side,200,undefined,true)
  services.approve=async()=>{throw Error('unexpected prompt')}
  const {domain,types:{Order,TypedDataSign},message}=await api.authorize(id,'')
  await assert.rejects(api.authorize(id,''))
  const signature=await wallet.signTypedData(domain,{Order,TypedDataSign},message)
  const result=await api.submit(id,signature)
  assert.equal(result.state,'handoff')
  assert.equal(posts.length,0)
  assert.notEqual((await api.submit(id,signature)).state,'handoff')
 })
 test(side+' no proof never permits legacy, unsigned, foreign or denied orders',async()=>{
  for(const [tolerance,device] of [[200,false],[undefined,true]]){
   const {api,id}=await fixture(side,tolerance,undefined,device)
   await assert.rejects(api.authorize(id,''))
  }
  const {api,id,services,posts}=await fixture(side,200,undefined,true)
  services.eligible=async()=>false
  await assert.rejects(api.authorize(id,''))
  services.eligible=async()=>true
  await assert.rejects(api.authorize(id,'invalid'))
  const {domain,types:{Order,TypedDataSign},message}=await api.authorize(id,'')
  const wrong=await Wallet.createRandom().signTypedData(domain,{Order,TypedDataSign},message)
  assert.equal((await api.submit(id,wrong)).state,'expired')
  assert.equal(posts.length,0)
 })
}
