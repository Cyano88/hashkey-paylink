import test from 'node:test'
import assert from 'node:assert/strict'
import {getAddress,padHex} from 'viem'
import {bankReviewResponse,bankSnapshot,bankTransfersEnabled,bankCashAvailability} from '../../api/pocket/gateway-bank-pilot.mjs'
import {createPocketBankWithdrawHandler} from '../../api/pocket/bank-withdraw.ts'
const receive='0x'+'a'.repeat(40),refund='0x'+'b'.repeat(40)
const providerAccount={amountToTransfer:'0.52',network:'base',currency:'USDC',validUntil:new Date(Date.now()+300000).toISOString(),receiveAddress:receive}
const order={source:'bank-withdraw',refund_address:refund,receive_address:receive,amount_usdc:'0.52',raw:{amount:'0.5',providerAccount}}
test('verified delivery closes once and can resume after a partial ledger update',async()=>{
 const {closeDeliveredBank}=await import('../../api/pocket/gateway-bank-pilot.mjs')
 const tx='0x'+'af'.repeat(32)
 let row={kind:'bank_payout',metadata:{funding:'gateway-direct'},state:'authorized',ownerId:'owner',id:'id'}
 const states=[]
 const repo={update:async input=>{
  assert.equal(input.expectedState,row.state)
  assert.equal(input.transactionHash,tx)
  states.push(input.state)
  return row={...row,state:input.state,transactionHash:tx}
 }}
 await closeDeliveredBank(repo,row,tx)
 await closeDeliveredBank(repo,row,tx)
 assert.deepEqual(states,['submitted','completed'])
 await assert.rejects(closeDeliveredBank(repo,{...row,state:'submitted'},'0x'+'ef'.repeat(32)))
 await assert.rejects(closeDeliveredBank(repo,{...row,state:'failed'},tx))
 await closeDeliveredBank(repo,row={...row,state:'submitted'},tx)
 assert.deepEqual(states,['submitted','completed','completed'])
})
test('restart after submitted write closes the same payment without another submission',async()=>{
 const {closeDeliveredBank}=await import('../../api/pocket/gateway-bank-pilot.mjs')
 const tx='0x'+'ce'.repeat(32)
 let saved={kind:'bank_payout',metadata:{funding:'gateway-direct'},state:'authorized',ownerId:'owner',id:'id'}
 const writes=[]
 const repo={update:async input=>{
  assert.equal(saved.state,input.expectedState)
  assert.equal(saved.id,input.intentId)
  assert.equal(saved.ownerId,input.ownerId)
  if(input.state==='completed'&&writes.length===1&&first)throw Error('write interrupted')
  writes.push(input.state)
  return saved={...saved,state:input.state,transactionHash:input.transactionHash}
 }}
 let first=true
 await assert.rejects(closeDeliveredBank(repo,saved,tx),/write interrupted/)
 first=false
 await closeDeliveredBank(repo,structuredClone(saved),tx)
 await closeDeliveredBank(repo,structuredClone(saved),tx)
 assert.deepEqual(writes,['submitted','completed'])
 assert.equal(saved.transactionHash,tx)
})
test('retain exact provider terms separately from mutable provider status',()=>{
 const snap=bankSnapshot(order)
 assert.equal(snap.bankPrincipal,'500000')
 assert.equal(snap.bankReceive,receive)
 assert.equal(snap.bankRefund,refund)
 assert.equal(snap.bankExpiry,providerAccount.validUntil)
 for(const bad of [{currency:'USDT'},{network:'ethereum'},{amountToTransfer:'0.51'},{memo:'required'},{receiveAddress:refund}])
  assert.throws(()=>bankSnapshot({...order,raw:{...order.raw,providerAccount:{...providerAccount,...bad}}}))
 assert.doesNotThrow(()=>bankSnapshot({...order,amount_usdc:'1.01',raw:{...order.raw,providerAccount:{...providerAccount,amountToTransfer:'1.01'}}}))
})
test('Pixel review uses the same lower-case recipient as the signed Gateway destination',()=>{
 const mixed=getAddress(receive)
 assert.notEqual(mixed,receive)
 const orderWithChecksum={...order,receive_address:mixed}
 const execution={metadata:{bankPrincipal:'500000'}}
 const quote=to=>({credit:'520000',maxDebit:'521000',legs:[{data:{message:{spec:{destinationRecipient:padHex(to,{size:32})}}}}]})
 const review=to=>bankReviewResponse(orderWithChecksum,execution,'arc',quote(to))
 assert.equal(review(receive).recipient,mixed.toLowerCase())
 assert.throws(()=>review(refund))
 assert.equal(orderWithChecksum.receive_address,mixed)
})
test('bank quotes support amounts above pilot bounds and reject unsafe debits',()=>{
 const review=(credit,maximum)=>bankReviewResponse(order,{metadata:{bankPrincipal:'500000'}},'arc',{
  credit,maxDebit:maximum,legs:[{data:{message:{spec:{destinationRecipient:padHex(receive,{size:32})}}}}]
 })
 for(const maximum of ['749556','756056','764347'])assert.equal(review('694347',maximum).maxDebit,maximum)
 assert.doesNotThrow(()=>review('694347','764348'))
 assert.throws(()=>review('694347','694346'))
 assert.doesNotThrow(()=>review('980000','1050000'))
 assert.doesNotThrow(()=>review('980001','1050001'))
 assert.doesNotThrow(()=>review('1000250000','1000305000'))
 assert.throws(()=>review('1000250000','9007199254740992'))
 assert.throws(()=>review('0','1'))
})
test('cash availability is scoped to active payments, never to an account list',async()=>{
 const runtime=()=>({ready:true,journal:{bankUsed:async owner=>owner==='active'}})
 for(const user of ['first','second'])assert.deepEqual(await bankCashAvailability(user,runtime),{enabled:true})
 assert.equal((await bankCashAvailability('active',runtime)).reason,'pending')
 assert.equal((await bankCashAvailability('first',()=>({ready:false}))).enabled,false)
 assert.equal(bankTransfersEnabled(' '),false)
})
test('operations switch still prevents orders and signatures',async()=>{
 const prior=process.env.POCKET_BANK_GATEWAY_PILOT
 process.env.POCKET_BANK_GATEWAY_PILOT='false'
 try{
 let calls=0
 const handler=createPocketBankWithdrawHandler({verifyUser:async()=>({userId:'other-fixture'}),createBankReceive:async()=>{calls++;throw Error()}})
 for(const action of ['cashAvailable','prepare','cashReview','cashConfirm']){
  let status=200,data
  const res={status(x){status=x;return res},setHeader(){},json(x){data=x;return res}}
  await handler({method:'POST',headers:{'idempotency-key':'pocket:bank-withdraw:random-pilot-123456789'},body:{action,source_asset:'USDC',country:'NG',funding:'gateway-direct',sourceChain:'arc',intent_id:'test'}},res)
  if(action==='cashAvailable')assert.equal(data.data.enabled,false)
  else assert(status>=400)
 }
 assert.equal(calls,0)
 }finally{if(prior===undefined)delete process.env.POCKET_BANK_GATEWAY_PILOT;else process.env.POCKET_BANK_GATEWAY_PILOT=prior}
})
