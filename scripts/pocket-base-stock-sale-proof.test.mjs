import test from 'node:test'
import assert from 'node:assert/strict'
import {toEventSelector,padHex,encodeAbiParameters,parseAbiParameters} from 'viem'
import {entryPoint07Address as entry} from 'viem/account-abstraction'
import {checkBaseSale,inspectBaseSale} from '../api/pocket/base-stock-sale-proof.ts'

const hex=(n,size=20)=>'0x'+n.repeat(size)
const wallet=hex('11'),pool=hex('22'),stock='0xb20000000000000000000078ee7ce2fe4908108c'
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const txHash=hex('33',32),userOpHash=hex('44',32),blockHash=hex('55',32)
const sale={wallet,stock,txHash,userOpHash,inputUnits:'125',minimumUsdcUnits:'990000'}
const start={address:entry,topics:[toEventSelector('BeforeExecution()')],data:'0x'}
const op=(hash=userOpHash,sender=wallet,success=true)=>({address:entry,
 topics:[toEventSelector('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)'),hash,padHex(sender),padHex(pool)],
 data:encodeAbiParameters(parseAbiParameters('uint256,bool,uint256,uint256'),[0n,success,0n,0n])})
const move=(address,from,to,value)=>({address,topics:[toEventSelector('Transfer(address,address,uint256)'),padHex(from),padHex(to)],
 data:encodeAbiParameters(parseAbiParameters('uint256'),[value])})
const debit=move(stock,wallet,pool,125n),credit=move(usdc,pool,wallet,1000000n),other=op(hex('66',32),pool)
const receipt=(...logs)=>({to:entry,status:'success',transactionHash:txHash,blockNumber:100n,blockHash,
 logs:logs.map((l,logIndex)=>({logIndex,removed:false,blockHash,transactionHash:txHash,...l}))})
const valid=receipt(start,debit,credit,op())
test('only the matching operation supplies the stock debit and proceeds',()=>{
 const r=inspectBaseSale(sale,receipt(start,credit,other,debit,credit,op(),credit),8453)
 assert.equal(r.state,'base-proceeds-verified')
 assert.equal(r.settledUsdcUnits,'1000000')
 assert.equal(r.filledStockUnits,'125')
 assert.equal(r.cashCreditUnits,undefined)
})
test('reject unrelated, removed, duplicate, unsuccessful and underpaid operations',()=>{
 for(const r of [receipt(debit,credit,op()),receipt(start,credit,other,debit,op()),receipt(start,debit,op(),credit),
  receipt(start,debit,credit,op(),op()),receipt(start,debit,credit,op(userOpHash,pool)),
  receipt(start,debit,credit,op(userOpHash,wallet,false)),receipt(start,debit,{...credit,removed:true},op()),
  receipt(start,debit,move(usdc,pool,wallet,989999n),op()),receipt(start,debit,credit,move(usdc,wallet,pool,10n),op()),
  receipt(start,debit,debit,credit,op()),{...valid,status:'reverted'},{...valid,to:pool}]){
  assert.equal(inspectBaseSale(sale,r,8453).state,'unverified')
 }
 assert.equal(inspectBaseSale(sale,valid,1).state,'unverified')
})
test('verify canonical block, finality and RPC errors without reporting a failed payment',async()=>{
 const client={getChainId:async()=>8453,getTransactionReceipt:async()=>valid,getBlock:async()=>({number:100n,hash:blockHash,timestamp:1700000000n})}
 assert.equal((await checkBaseSale(sale,client)).state,'base-proceeds-verified')
 for(const patch of [{getChainId:async()=>1},{getTransactionReceipt:async()=>{throw Error('offline')}},
 {getBlock:async()=>({number:99n,hash:blockHash})},{getBlock:async()=>({number:100n,hash:txHash})}]){
  assert.equal((await checkBaseSale(sale,{...client,...patch})).state,'unverified')
 }
})

import {inspectBasePurchase,checkBasePurchase} from '../api/pocket/base-stock-sale-proof.ts'
test('Base stock buy requires the correct gross debit, treasury fee and stock credit in one operation',async()=>{
 const feeTreasury=hex('55')
 const buy={wallet,stock,txHash,userOpHash,inputUnits:'10000000',minimumStockUnits:'200',feeTreasury}
 const pay=move(usdc,wallet,pool,9970000n),fee=move(usdc,wallet,feeTreasury,30000n),fill=move(stock,pool,wallet,204n)
 const good=receipt(start,pay,fee,fill,op())
 const proof=inspectBasePurchase(buy,good,8453)
 assert.equal(proof.state,'base-purchase-verified')
 assert.equal(proof.settledUsdcUnits,'10000000')
 assert.equal(proof.filledStockUnits,'204')
 assert.equal(proof.platformFeeUsdcUnits,'30000')
 for(const r of [receipt(start,pay,fill,op()),receipt(start,move(usdc,wallet,pool,10000000n),fill,op()),
  receipt(start,pay,fee,move(stock,pool,wallet,199n),op()),receipt(start,pay,fee,other,fill,op()),
  receipt(start,pay,fee,fill,op(userOpHash,wallet,false)),receipt(start,pay,fee,fill,fee,op())]){
  assert.equal(inspectBasePurchase(buy,r,8453).state,'unverified')
 }
 const reader={getChainId:async()=>8453,getTransactionReceipt:async()=>good,getBlock:async()=>({number:100n,hash:blockHash,timestamp:1700000000n})}
 assert.deepEqual(await checkBasePurchase(buy,reader),{...proof,settledAt:'1700000000000'})
 reader.getBlock=async()=>({number:99n,hash:blockHash})
 assert.equal((await checkBasePurchase(buy,reader)).state,'unverified')
})

import {applyBaseStockCheck} from '../api/circle-pocket-action-journal.ts'
import {reconcileBaseStock} from '../api/pocket/base-stock-reconciliation.ts'
function setup(){
 const row={id:'s',action:'wallet.base-stock',ownerId:'test',idempotencyKey:'order',status:'submitted',updatedAt:1,createdAt:1,
   metadata:{network:'base',symbol:'NVDAc',walletAddress:wallet,stockAddress:stock,txHash,userOpHash,side:'sell',inputUnits:'125',minimumOutputUnits:'990000'}}
 const store={actions:{s:structuredClone(row)}}
 const reader={getChainId:async()=>8453,getTransactionReceipt:async()=>valid,getBlock:async()=>({number:100n,hash:blockHash,timestamp:1700000000n})}
 const opts={now:1700000010000,reader,commit:async(...args)=>applyBaseStockCheck(store,...args)}
 return {row,store,opts}
}
test('final sale recorded exactly once without inventing a Pocket Cash deposit',async()=>{
 const {row,store,opts}=setup()
 assert.equal(await reconcileBaseStock(row,opts),'reconciled')
 const m=store.actions.s.metadata
 assert.equal(m.settledAt,'1700000000000')
 assert.equal(m.cashReturnStatus,'awaiting-deposit')
 assert.equal(m.cashCreditUnits,undefined)
 assert.equal(m.settledUsdcUnits,'1000000')
 assert.equal(await reconcileBaseStock(row,opts),'unchanged')
 const dup={...row,id:'dup',idempotencyKey:'second'}
 store.actions.dup=structuredClone(dup)
 assert.equal(await reconcileBaseStock(dup,opts),'review')
 assert.equal(store.actions.dup.status,'submitted')
})
test('purchase posts actual units and fee to the portfolio',async()=>{
 const {row,store,opts}=setup()
 const feeTreasury=hex('55')
 Object.assign(row.metadata,{side:'buy',feeTreasury,inputUnits:'10000000',minimumOutputUnits:'200'})
 store.actions.s=structuredClone(row)
 opts.reader.getTransactionReceipt=async()=>receipt(start,move(usdc,wallet,pool,9970000n),move(usdc,wallet,feeTreasury,30000n),move(stock,pool,wallet,204n),op())
 assert.equal(await reconcileBaseStock(row,opts),'reconciled')
 assert.equal(store.actions.s.metadata.filledStockUnits,'204')
 assert.equal(store.actions.s.metadata.platformFeeUsdcUnits,'30000')
 assert.equal(store.actions.s.metadata.cashReturnStatus,undefined)
})
test('unfinalized, missing timestamp or offline receipts back off without a second RPC',async()=>{
 for(const getBlock of [async()=>({number:99n}),async()=>({number:100n,hash:blockHash}),async()=>{throw Error('offline')}]){
  const {row,store,opts}=setup()
  opts.reader.getBlock=getBlock
  assert.equal(await reconcileBaseStock(row,opts),'unchanged')
  const updated=store.actions.s
  assert.equal(updated.status,'submitted')
  assert.equal(Number(updated.metadata.nextStockCheck),opts.now+30000)
  let calls=0
  opts.reader.getChainId=async()=>++calls
  await reconcileBaseStock(updated,opts)
  assert.equal(calls,0)
 }
})
test('stale snapshots and unrelated symbols cannot post a fill',async()=>{
 const {row,store,opts}=setup()
 store.actions.s.metadata.minimumOutputUnits='999999'
 assert.equal(await reconcileBaseStock(row,opts),'unchanged')
 row.metadata.symbol='AAPLc'
 assert.equal(await reconcileBaseStock(row,opts),'review')
 assert.equal(store.actions.s.status,'submitted')
})

import {baseStockOperation} from '../api/pocket/base-stock-sale-proof.ts'
test('Circle transaction must contain exactly one successful operation for this wallet',()=>{
 assert.equal(baseStockOperation(valid,wallet),userOpHash)
 assert.equal(baseStockOperation(valid,pool),null)
 assert.equal(baseStockOperation(receipt(start,op(),op(hex('77',32))),wallet),null)
 assert.equal(baseStockOperation(receipt(start,op(userOpHash,wallet,false)),wallet),null)
})

import {stockDisplay} from '../api/pocket/base-stock-display.ts'
test('verified buy visible before finality without completing the journal or posting twice',async()=>{
 const {row,store,opts}=setup(),feeTreasury=hex('55')
 Object.assign(row.metadata,{side:'buy',feeTreasury,inputUnits:'1000000',minimumOutputUnits:'702397'})
 store.actions.s=structuredClone(row)
 opts.reader.getTransactionReceipt=async()=>receipt(start,move(stock,pool,wallet,709111n),move(usdc,wallet,pool,997000n),move(usdc,wallet,feeTreasury,3000n),op())
 const block=opts.reader.getBlock
 opts.reader.getBlock=async q=>q.blockTag?{number:99n}:block(q)
 assert.equal(stockDisplay(row),undefined)
 assert.equal(await reconcileBaseStock(row,opts),'unchanged')
 const first=structuredClone(store.actions.s)
 assert.equal(first.status,'submitted')
 assert.equal(first.metadata.settledAt,undefined)
 assert.equal(stockDisplay(first).filledStockUnits,'709111')
 assert.equal(stockDisplay(first).settledUsdcUnits,'1000000')
 assert.equal(stockDisplay(first).platformFeeUsdcUnits,'3000')
 opts.reader.getBlock=block
 opts.now+=31000
 assert.equal(await reconcileBaseStock(first,opts),'reconciled')
 assert.equal(store.actions.s.status,'completed')
 assert.equal(stockDisplay(store.actions.s).filledStockUnits,'709111')
 assert.equal(await reconcileBaseStock(first,opts),'unchanged')
})
test('sale shown after inclusion, withdrawn from display on conflicting block',async()=>{
 const {row,store,opts}=setup()
 opts.reader.getBlock=async q=>q.blockTag?{number:99n}:{number:100n,hash:blockHash,timestamp:1700000000n}
 await reconcileBaseStock(row,opts)
 const first=structuredClone(store.actions.s)
 assert.equal(stockDisplay(first).side,'sell')
 assert.equal(first.metadata.cashReturnStatus,undefined)
 opts.now+=31000
 opts.reader.getBlock=async()=>({number:100n,hash:'0x'+'af'.repeat(32),timestamp:1700000000n})
 await reconcileBaseStock(first,opts)
 assert.equal(stockDisplay(store.actions.s),undefined)
 assert.equal(store.actions.s.status,'submitted')
})

import {verifyIncludedTrade} from '../api/pocket/base-stock-reconciliation.ts'
import {applyStockEvent} from '../api/circle-pocket-action-journal.ts'
test('a canonical stock fill permits a separate trade before finality, never a stale proof or second reservation',async()=>{
 const {store,opts}=setup(),prev=store.actions.s
 Object.assign(prev.metadata,{walletId:'circle',challengeId:'challenge',executionBlock:blockHash,
  executedAt:'1700000000000',executionStock:'125',executionUsdc:'1000000',executionFee:'0'})
 assert.equal(await verifyIncludedTrade(prev,opts.reader),true)
 for(const change of [{funding:'gateway-stock'},{executionStock:'126'},{userOpHash:hex('77',32)},{symbol:'INTCc'},{challengeId:''}]){
  assert.equal(await verifyIncludedTrade({...prev,metadata:{...prev.metadata,...change}},opts.reader),false)
 }
 assert.equal(await verifyIncludedTrade(prev,{...opts.reader,getChainId:async()=>1}),false)
 assert.equal(await verifyIncludedTrade(prev,{...opts.reader,getBlock:async()=>({number:100n,hash:hex('88',32),timestamp:1700000000n})}),false)
 const id='12345678-1234-4321-abcd-123456789012',now=Date.now()
 store.stockReviews={[id]:{owner:'test',orderId:id,side:'sell',walletId:'circle',symbol:'INTCc',stage:'review',expiresAt:now+60000,
  review:{route:'base-direct-sell-v2'},expected:{taker:wallet,fromToken:stock}}}
 const reserve=prior=>applyStockEvent(store,'test',id,{kind:'execution'},now,prior)
 assert.throws(()=>reserve([]),{code:'wallet_action_pending'})
 const proof=structuredClone(prev)
 prev.updatedAt++
 assert.throws(()=>reserve([proof]),{code:'wallet_action_pending'})
 prev.updatedAt--
 store.actions.other={...prev,id:'other',status:'started'}
 assert.throws(()=>reserve([proof]),{code:'wallet_action_pending'})
 delete store.actions.other
 assert.equal(reserve([proof]),true)
 assert.equal(reserve([proof]),false)
 assert.equal(prev.status,'submitted')
})
