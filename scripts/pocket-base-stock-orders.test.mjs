import test from 'node:test'
import assert from 'node:assert/strict'
import {applyStockEvent} from '../api/circle-pocket-action-journal.ts'
import {stockOrders} from '../api/pocket/base-stock-orders.ts'
import {createSalePreview} from '../api/pocket/base-stock-sell-preview.ts'
function fixture(side='sell'){
 const store={actions:{}},owner='alice',wallet='0x'+'1'.repeat(40)
 let calls=0
 const deps={
  verify:async req=>({userId:req.owner??owner}),eligible:async()=>true,authorize:async(_,__,req)=>req.pin===true,
  correlate:async()=>({state:'submitted',txHash:'0x'+'2'.repeat(64),userOpHash:'0x'+'3'.repeat(64)}),
  funded:async()=>false,
  find:async(user,key,action)=>Object.values(store.actions).find(r=>r.ownerId===user&&r.idempotencyKey===key&&r.action===action),
  event:async(...args)=>applyStockEvent(store,...args,Date.now()),
  read:async(_,id)=>structuredClone(store.stockReviews[id]),
  review:async(_,order,token,d)=>{
   d.onWallet('circle-id')
   d.retain({transaction:{data:'unsigned'}},{taker:wallet,fromToken:'stock',toToken:'cash',permitHash:'digest',minimumOutputUnits:'99'})
   return {...order,state:'preview',reviewedEnvelope:true,executable:false,signatureVerified:false,output:'base-usdc',approvalUnits:'100',swapInputUnits:'100',
     expectedOutputUnits:'100',minimumOutputUnits:'99',saleShareUnits:'100',quotedFeeUsdcUnits:'1',platformFeeUsdcUnits:'0',permitDeadlineSeconds:String(Math.floor(Date.now()/1000)+120)}
  },
  step:async(row,session,{reserve})=>{
    const exec=!!session.signature
    if(!await reserve(row,exec?'execution':'permit'))throw Error()
    calls++
    return exec?{state:'trade-approval',challengeId:'exec'}:{state:'permit-approval',challengeId:'permit'}
  }}
 const orders=stockOrders(deps)
 const res={setHeader(){},status(){return this},json:x=>x}
 const order={symbol:'NVDAc',inputUnits:'100',side}
 const run=(body,options={})=>orders.handle({body,pin:true,get:()=>undefined,...options},res)
 const start=async()=>{
   const p=await orders.prepare(owner,order,'secret-session')
   return (await p.save(p.result)).orderId
 }
 return {deps,store,run,start,res,orders,calls:()=>calls}
}
const confirm=orderId=>({action:'confirm',orderId,userToken:'secret-session'})
const signed=orderId=>({...confirm(orderId),action:'signed',challengeId:'permit',signature:'0x1234'})
test('preview retains server order only, rejects impersonation and unapproved changes',async()=>{
 const f=fixture()
 const preview=createSalePreview(f.deps.eligible,f.deps.verify,undefined,f.orders)
 const r=await preview({body:{symbol:'NVDAc',inputUnits:'100',userToken:'secret-session'}},f.res)
 assert.ok(r.orderId)
 assert.equal(r.review,undefined)
 assert.equal((await f.run(confirm(r.orderId),{pin:false})).state,'unavailable')
 assert.equal((await f.run(confirm(r.orderId),{owner:'bob'})).state,'unavailable')
 assert.equal((await f.run({...confirm(r.orderId),inputUnits:'999'})).state,'invalid')
 assert.equal(f.calls(),0)
})
test('concurrent taps, restart and replay issue each challenge once',async()=>{
 const f=fixture(),id=await f.start()
 await Promise.all([f.run(confirm(id)),f.run(confirm(id))])
 assert.equal(f.calls(),1)
 const resumed=stockOrders(f.deps)
 const restored=await resumed.handle({body:{action:'status',orderId:id}},f.res)
 assert.equal(restored.state,'permit-approval')
 assert.equal(restored.inputUnits,'100')
 assert.equal(restored.review,undefined)
 assert.equal((await f.run({...signed(id),challengeId:'wrong'})).state,'unavailable')
 await Promise.all([f.run(signed(id)),f.run(signed(id))])
 assert.equal(f.calls(),2)
 assert.equal((await f.run(signed(id))).state,'pending')
 assert.equal((await f.run({action:'cancel',orderId:id})).state,'pending')
 assert.equal(Object.keys(f.store.actions).length,1)
 assert.equal((await f.run({...confirm(id),action:'check',txHash:'forged'})).state,'invalid')
 assert.equal((await f.run({...confirm(id),action:'check'})).state,'submitted')
 assert.equal(Object.values(f.store.actions)[0].status,'submitted')
 assert.equal(f.store.stockReviews[id],undefined)
 assert.deepEqual(await f.run({action:'status',orderId:id}),{state:'submitted',orderId:id})
 assert.equal((await f.run({action:'status',orderId:id},{owner:'other'})).state,'unavailable')
 Object.values(f.store.actions)[0].status='completed'
 assert.deepEqual(await f.run({action:'check',orderId:id}),{state:'completed',orderId:id})
 assert.equal(f.calls(),2)
 assert.doesNotMatch(JSON.stringify(f.store),/secret-session|0x1234/)
})
test('permit cancellation and expired orders leave no wallet reservation',async()=>{
 const f=fixture(),id=await f.start()
 await f.run(confirm(id))
 assert.equal((await f.run({action:'cancel',orderId:id})).state,'cancelled')
 assert.equal((await f.run(signed(id))).state,'unavailable')
 const other=await f.start()
 f.store.stockReviews[other].expiresAt=1
 assert.equal((await f.run(confirm(other))).state,'expired')
 assert.equal(Object.keys(f.store.actions).length,0)
})
test('buy cannot spend unrelated Base funds',async()=>{
 const f=fixture('buy'),id=await f.start()
 assert.equal((await f.run(confirm(id))).state,'funding-required')
 assert.equal(f.calls(),0)
})

import {salesEnabled,saleControls} from '../api/pocket/base-stock-execution.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'
test('sale adapter requires location configuration, reconciliation, active symbol and owner approval',async()=>{
 const env={POCKET_BASE_STOCK_SALES:'true',POCKET_BASE_STOCK_RECONCILIATION:'true',POCKET_STOCK_LOCATION_V1:'a'.repeat(64),POCKET_STOCKS_CDP_KEY_ID:'fixture',POCKET_STOCKS_CDP_KEY_SECRET:'fixture'}
 for(const key of Object.keys(env))assert.equal(salesEnabled({...env,[key]:undefined}),false)
 const symbol='NVDAc'
 let calls=0
 const controls=saleControls(env,async(token,owner)=>{calls++;return token==='valid'&&owner==='alice'},async()=>'active')
 assert.equal(await controls.eligible('alice',symbol,'sell'),true)
 assert.equal(await controls.eligible('alice',symbol,'buy'),false)
 assert.equal(await controls.eligible('alice','missing','sell'),false)
 assert.equal(await controls.funded({}),false)
 const f=fixture()
 f.deps.authorize=controls.authorize
 const id=await f.start()
 assert.equal((await f.run(confirm(id))).state,'unavailable')
 const headers={get:name=>name==='x-pocket-payment-approval'?'valid':undefined}
 assert.equal((await f.run({...confirm(id),approval:'valid'})).state,'invalid')
 assert.equal((await f.run({...confirm(id),userToken:''},headers)).state,'invalid')
 assert.equal(calls,0)
 assert.equal((await f.run(confirm(id),headers)).state,'permit-approval')
 assert.equal(calls,1)
 assert.equal((await f.run({...signed(id),approval:'valid'})).state,'invalid')
 assert.equal((await f.run(signed(id))).state,'trade-approval')
 assert.equal(calls,1)
 env.POCKET_BASE_STOCK_SALES='false'
 assert.equal(await controls.eligible('alice',symbol,'sell'),false)
})

test('disabling new sales still allows owner status, checking and cancellation',async()=>{
 const f=fixture(),id=await f.start()
 await f.run(confirm(id))
 f.deps.eligible=async()=>false
 assert.equal((await f.run({action:'status',orderId:id})).state,'permit-approval')
 assert.equal((await f.run(signed(id))).state,'unavailable')
 assert.equal((await f.run({action:'cancel',orderId:id})).state,'cancelled')
 const second=fixture(),other=await second.start()
 await second.run(confirm(other))
 await second.run(signed(other))
 second.deps.eligible=async()=>false
 assert.equal((await second.run({action:'status',orderId:other})).state,'trade-approval')
 assert.equal((await second.run({...confirm(other),action:'check'})).state,'submitted')
 assert.equal(second.calls(),2)
})

import {saleBatch} from '../api/pocket/base-stock-direct-sale.ts'
import {decodeFunctionData,parseAbi} from 'viem'
test('direct sale has a single execution reservation even on concurrent taps',async()=>{
 const f=fixture(),id=await f.start()
 f.store.stockReviews[id].review={route:'nvda-direct-v1'}
 let count=0
 f.deps.step=async(row,session,{reserve})=>{
   if(!await reserve(row,'execution'))throw Error()
   count++
   return {state:'trade-approval',challengeId:'direct'}
 }
 await f.run(confirm(id),{pin:false})
 assert.equal(count,0)
 await Promise.all([f.run(confirm(id)),f.run(confirm(id))])
 assert.equal(count,1)
 assert.equal(f.store.stockReviews[id].stage,'trade-approval')
 assert.equal((await f.run({action:'check',orderId:id,userToken:'fixture'})).state,'submitted')
})
test('direct batch caps NVDAc, pins minimum and wallet, clears allowance',()=>{
 const wallet='0x'+'1'.repeat(40),router='0x698cb2b6dd822994581fea6ea4fc755d1363a92f',stock='0xb20000000000000000000078ee7ce2fe4908108c'
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))'])
 const data=saleBatch(wallet,123n,456n,1900000000,'NVDAc',10)
 const [calls]=decodeFunctionData({abi,data}).args
 assert.deepEqual(calls.map(c=>c.target.toLowerCase()),[stock,stock,router,stock])
 assert.ok(calls.every(c=>c.value===0n))
 const decoded=calls.map(c=>decodeFunctionData({abi,data:c.data}))
 for(const i of [0,1,3]){
  assert.equal(decoded[i].functionName,'approve')
  assert.equal(decoded[i].args[0].toLowerCase(),router)
  assert.equal(decoded[i].args[1],i===1?123n:0n)
 }
 const [input,output,tick,recipient,deadline,amount,min,limit]=decoded[2].args[0]
 assert.deepEqual([input.toLowerCase(),output.toLowerCase(),tick,recipient,deadline,amount,min,limit],
  [stock,'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',10,wallet,1900000000n,123n,456n,0n])
 assert.throws(()=>saleBatch(wallet,100n,0n,1900000000,'NVDAc',10))
})

test('wallet purchase is one execution without a Gateway transfer',async()=>{
 const ctx=fixture('buy'),wallet='0x'+'1'.repeat(40)
 const {deps,run,start,store}=ctx
 const old=deps.review
 deps.review=async(...args)=>{
   const r=await old(...args)
   args[3].retain({route:'nvda-direct-buy-v1'},{taker:wallet,fromToken:'usdc',toToken:'stock',permitHash:'',minimumOutputUnits:'99'})
   return {...r,output:'stock',saleShareUnits:null,quotedFeeUsdcUnits:'0'}
 }
 let issued=0
 deps.funded=async()=>{throw Error('Unexpected Gateway funding')}
 deps.step=async(row,session,{reserve})=>{
  assert.ok(await reserve(row,'execution'))
  issued++
  return {state:'trade-approval',challengeId:'only'}
 }
 const id=await start()
 assert.equal((await run({action:'status',orderId:id})).maxDebitUnits,'100')
 assert.equal((await run(confirm(id))).state,'trade-approval')
 assert.equal(issued,1)
 assert.equal(store.stockReviews[id].stage,'trade-approval')
 assert.equal((await run({...confirm(id),action:'check'})).state,'submitted')
 const record=Object.values(store.actions)[0]
 const receipt={side:'buy',symbol:'NVDAc',filledStockUnits:'99',settledUsdcUnits:'100',platformFeeUsdcUnits:'0',txHash:record.metadata.txHash,settledAt:String(Date.now())}
 Object.assign(record.metadata,receipt)
 const status={action:'status',orderId:id}
 assert.equal((await run(status)).receipt,undefined)
 Object.assign(record.metadata,{executionBlock:'0x'+'aa'.repeat(32),executedAt:receipt.settledAt,
   executionStock:'99',executionUsdc:'100',executionFee:'0',minimumOutputUnits:'98'})
 const filled=await run(status)
 assert.equal(filled.state,'submitted')
 assert.equal(filled.execution,'filled')
 assert.deepEqual(filled.receipt,receipt)
 assert.equal((await run(status,{owner:'mallory'})).receipt,undefined)
 record.status='completed'
 assert.deepEqual((await run(status)).receipt,receipt)
 assert.equal((await run(status,{owner:'mallory'})).receipt,undefined)
})
test('buy batch spends gross once and clears exact allowance',async()=>{
 const wallet='0x'+'1'.repeat(40)
 const {purchaseBatch,purchaseFee}=await import('../api/pocket/base-stock-direct-sale.ts')
 const {decodeFunctionData,parseAbi}=await import('viem')
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function transfer(address,uint256)','function exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)'])
 const decode=data=>decodeFunctionData({abi,data})
 const calls=decode(purchaseBatch(wallet,10000000n,99n,123,'NVDAc',10)).args[0]
 const parts=calls.map(c=>decode(c.data))
 assert.deepEqual(parts.map(x=>x.functionName),['approve','approve','exactInputSingle','approve','transfer'])
 assert.equal(parts[1].args[1],9970000n)
 assert.equal(parts[3].args[1],0n)
 assert.equal(parts[4].args[1],30000n)
 assert.equal(parts[4].args[0].toLowerCase(),'0xce5df9e1115f81a2fc2f65941b20b820d508e753')
 assert.equal(parts[2].args[0][3].toLowerCase(),wallet.toLowerCase())
 assert.deepEqual(parts[2].args[0].slice(4),[123n,9970000n,99n,0n])
 assert.equal(purchaseFee(333n),0n)
})

test('Base wallet shortfall is exact and cannot issue an approval or save a trade',async()=>{
 const {createBuyPreview}=await import('../api/pocket/base-stock-sell-preview.ts')
 const {reviewBaseStock}=await import('../api/pocket/base-stock-cash.ts')
 const {deps,res,store}=fixture('buy')
 const address='0x'+'1'.repeat(40)
 let reads=0
 deps.review=(owner,order,token,d)=>reviewBaseStock(owner,order,token,{
  ...d,status:async()=> 'active',
  read:async()=>{reads++;return {chain:'base',purpose:'payment',privyUserId:owner,circleBlockchain:'BASE',circleWalletId:'wallet',circleWalletAddress:address}},
  readWallet:async()=>({state:'LIVE',id:'wallet',address,blockchain:'BASE',accountType:'SCA'}),
  signer:async()=> '0x'+'2'.repeat(40),
  salePosition:async(wallet,asset,buy)=>{
   assert.equal(wallet,address)
   assert.equal(buy,true)
   return {balance:3000000n,multiplier:10n**18n}
  }
 })
 const orders=stockOrders(deps)
 const preview=createBuyPreview(deps.eligible,deps.verify,undefined,orders)
 const result=await preview({body:{symbol:'NVDAc',inputUnits:'10000000',userToken:'fixture'}},res)
 assert.deepEqual(result,{state:'insufficient-usdc',shortfallUnits:'7000000',executable:false})
 assert.equal(reads,1)
 assert.deepEqual(store.actions,{})
 assert.equal(Object.keys(store.stockReviews??{}).length,0)
})

test('terminal Circle failure closes only its matching trade and cannot issue again',async()=>{
 const f=fixture(), id=await f.start()
 await f.run(confirm(id))
 await f.run(signed(id))
 const check={...confirm(id),action:'check'}
 f.deps.correlate=async()=>({state:'pending'})
 assert.equal((await f.run(check)).state,'pending')
 const row=Object.values(f.store.actions)[0]
 assert.equal(row.status,'started')
 f.deps.correlate=async()=>({state:'failed'})
 assert.equal((await f.run(check)).state,'failed')
 assert.equal(row.status,'failed')
 assert.equal(f.store.stockReviews[id],undefined)
 assert.equal((await f.run(confirm(id))).state,'unavailable')
 assert.equal(f.calls(),2)
})

test('every catalogue order pins its exact stock, side, pool spacing, wallet and minimum',async()=>{
 const {baseStocks,directStockReview}=await import('../api/pocket/base-stock-assets.ts')
 const {purchaseBatch}=await import('../api/pocket/base-stock-direct-sale.ts')
 const {filledShares}=await import('../api/pocket/base-stock-display.ts')
 const wallet='0x'+'1'.repeat(40),usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))'])
 const decode=data=>decodeFunctionData({abi,data}).args[0]
 assert.ok(Object.keys(baseStocks).length>=247)
 for(const [symbol,{address}] of Object.entries(baseStocks)){
   for(const side of ['buy','sell']){
     const buy=side==='buy'
     const calls=decode((buy?purchaseBatch:saleBatch)(wallet,1000000n,94n,1800000000,symbol,10))
     const [input,output,tick,recipient,deadline,net,min]=decode(calls[2].data)
     assert.equal(input.toLowerCase(),buy?usdc:address)
     assert.equal(output.toLowerCase(),buy?address:usdc)
     assert.equal(calls[1].target.toLowerCase(),input.toLowerCase())
     assert.equal(calls[3].target.toLowerCase(),input.toLowerCase())
     assert.equal(tick,10);assert.equal(recipient,wallet);assert.equal(deadline,1800000000n)
     assert.equal(net,buy?997000n:1000000n);assert.equal(min,94n)
     assert.ok(directStockReview(symbol,side,{route:'base-direct-'+side+'-v2'}))
     assert.equal(directStockReview(symbol,side,{route:buy?'nvda-direct-buy-v1':'nvda-direct-v1'}),symbol==='NVDAc')
   }
 }
 for(const bad of ['constructor','__proto__','NVDA','',wallet]){
   assert.throws(()=>saleBatch(wallet,1n,1n,123,bad,10))
   assert.throws(()=>purchaseBatch(wallet,1n,1n,123,bad,10))
 }
 assert.throws(()=>purchaseBatch(wallet,1n,1n,123,'NVDAc',999))
 assert.equal(filledShares({filledStockUnits:'100000000',tradeMultiplier:'1010000000000000000'}),'101000000')
 assert.equal(filledShares({filledStockUnits:'100000000'}),undefined)
})

test('Base Uniswap route binds deadline, minimum, stock, recipient, exact allowance and reset in one batch',async()=>{
 const {purchaseBatch}=await import('../api/pocket/base-stock-direct-sale.ts')
 const {baseStocks}=await import('../api/pocket/base-stock-assets.ts')
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function multicall(uint256,bytes[])','function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))'])
 const decode=data=>decodeFunctionData({abi,data}).args
 const wallet='0x'+'1'.repeat(40),usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',router='0x2626664c2603336e57b271c5c0b26f421741e481'
 for(const buy of [false,true]){
   const batch=buy?purchaseBatch:saleBatch
   assert.throws(()=>batch(wallet,1000000n,95n,1800000000,'HOODc',10,'uni'))
   assert.throws(()=>batch(wallet,1000000n,95n,1800000000,'HOODc',10000,'other'))
   const [calls]=decode(batch(wallet,1000000n,95n,1800000000,'HOODc',10000,'uni'))
   assert.equal(calls.length,buy?5:4)
   assert.equal(calls[2].target.toLowerCase(),router)
   const [deadline,swaps]=decode(calls[2].data)
   assert.equal(deadline,1800000000n);assert.equal(swaps.length,1)
   const [[from,to,fee,recipient,amount,min,limit]]=decode(swaps[0])
   assert.equal(from.toLowerCase(),buy?usdc:baseStocks.HOODc.address)
   assert.equal(to.toLowerCase(),buy?baseStocks.HOODc.address:usdc)
   assert.equal(fee,10000);assert.equal(recipient,wallet);assert.equal(amount,buy?997000n:1000000n)
   assert.equal(min,95n);assert.equal(limit,0n)
   for(const i of [0,1,3]){
     const [spender,value]=decode(calls[i].data)
     assert.equal(spender.toLowerCase(),router);assert.equal(value,i===1?amount:0n)
     assert.equal(calls[i].target.toLowerCase(),from.toLowerCase())
   }
 }
})
