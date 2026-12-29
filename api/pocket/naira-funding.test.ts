import test from 'node:test'
import assert from 'node:assert/strict'
import {bindNairaPayer,closedWithoutPayment,personalOrder,instructions,matchingExpiry,verifyDelivery} from './naira-funding.js'
const i={owner:'test',reference:'pcng-'+'a'.repeat(32),amountNgn:'15000',rate:'1500',wallet:'0x'+'1'.repeat(40)}
const payer={owner:i.owner,type:'BVN' as const,fullName:'Sample Person',birthDate:'1990-01-01',number:'00000000000'}
const bank={accountName:'Person Sample',institution:'test',accountIdentifier:'0000000000'}
const payload=personalOrder(i,payer,bank)
const a={currency:'NGN',amountToTransfer:'15000',payerAmount:'15100',validUntil:'2099-01-01T00:00:00Z',institution:'Sample',accountName:'Sample',accountIdentifier:'0000000000'}
const order={...payload,id:'order-test',amount:'9.95',status:'initiated',providerAccount:a}
const details=instructions(i,order)
const hash='0x'+'2'.repeat(64)
const snapshot={...order,status:'settled',txHash:hash}
const log={logIndex:1,address:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef','0x'+'0'.repeat(64),'0x'+'0'.repeat(24)+i.wallet.slice(2)],data:'0x'+(9950000).toString(16).padStart(64,'0')}
const tx={transactionHash:hash,status:'success',logs:[log]}
test('customer identity and minimum',()=>{
  assert.equal(payload.source.kyc.personDetails.idDocument.type,'BVN')
  for(const patch of [{owner:'other'},{number:'invalid'},{birthDate:'2020-01-01'},{birthDate:'2001-02-29'}])
    assert.throws(()=>personalOrder(i,{...payer,...patch},bank))
  assert.throws(()=>personalOrder(i,payer,{...bank,accountName:'Other'}))
  assert.throws(()=>personalOrder({...i,amountNgn:'1499.99'},payer,bank))
})
test('show exact payer amount without leaking identity',()=>{
  assert.equal(details.payerAmount,'15100')
  assert.equal(instructions(i,{...order,providerAccount:{...a,payerAmount:undefined}}).payerAmount,'15000')
  assert.ok(!JSON.stringify(details).includes('birthDate'))
  for(const patch of [{payerAmount:'17000'},{payerAmount:'14999'},{payerAmount:'15000.001'},{validUntil:'2010-01-01Z'},{currency:'USD'}])
    assert.throws(()=>instructions(i,{...order,providerAccount:{...a,...patch}}))
})
test('successful Base receipt enables review only',()=>{
  assert.deepEqual(verifyDelivery(i,details,snapshot,8453,tx),{amount:'9.95',state:'ready_for_review',proof:'8453:'+hash+':1'})
})
test('reject mismatched, partial, ambiguous and removed evidence',()=>{
  for(const patch of [{id:'other'},{status:'pending'},{reference:'other'},{amount:'1.2'},{statusDetail:'under_review'},{txHash:'other'}])
    assert.throws(()=>verifyDelivery(i,details,{...snapshot,...patch},8453,tx))
  for(const patch of [{status:'reverted'},{logs:[]},{logs:[log,log]},{logs:[{...log,removed:true}]},{logs:[{...log,data:'0x01'}]},{logs:[{...log,address:i.wallet}]}])
    assert.throws(()=>verifyDelivery(i,details,snapshot,8453,{...tx,...patch}))
  assert.throws(()=>verifyDelivery(i,details,snapshot,1,tx))
  assert.throws(()=>verifyDelivery({...i,wallet:'0x'+'3'.repeat(40)},details,snapshot,8453,tx))
})

test('release only verified unpaid terminal orders',()=>{
  const expired={status:'expired',amountPaid:'0.00'}
  assert.ok(closedWithoutPayment(expired))
  for(const patch of [{amountPaid:null},{amountPaid:'1'},{status:'processing'},{txHash:hash},{statusDetail:'under_review'}])
    assert.ok(!closedWithoutPayment({...expired,...patch}))
})

test('re-priced excess requires exact USDC delivery and a fresh review',()=>{
  const repriced={...snapshot,amount:'10.55',rate:'1501',providerAccount:{...a,payerAmount:undefined,amountToTransfer:'16000'}}
  const paid={...tx,logs:[{...log,data:'0x'+(10550000).toString(16).padStart(64,'0')}]}
  assert.deepEqual(verifyDelivery(i,details,repriced,8453,paid),{proof:'8453:'+hash+':1',amount:'10.55',rate:'1501',adjusted:true,state:'ready_for_review'})
  assert.throws(()=>verifyDelivery(i,details,repriced,8453,tx))
  for(const patch of [{accountIdentifier:'1111111111'},{payerAmount:'15100'},{currency:'KES'}])
    assert.throws(()=>verifyDelivery(i,details,{...repriced,providerAccount:{...repriced.providerAccount,...patch}},8453,paid))
  assert.throws(()=>instructions(i,{...order,rate:'1501'}))
})

test('reuse existing Nigerian Basic and Advanced KYC, without exposing the job reference to Paycrest',()=>{
 const identity={level:'basic' as const,country:'NG',legalName:'Person Sample',reference:'test-job'}
 const evidence={...payer,verificationReference:identity.reference}
 for(const level of ['basic','advanced'] as const){
   const bound=bindNairaPayer(i.owner,{...identity,level},evidence)
   assert.equal(bound.fullName,identity.legalName)
   assert.ok(!JSON.stringify(personalOrder(i,bound,bank)).includes(identity.reference))
 }
})
test('reject unverified, unrelated and incomplete payer records before bank lookup',()=>{
 const identity={level:'basic' as const,country:'NG',legalName:payer.fullName,reference:'test-job'}
 const evidence={...payer,verificationReference:identity.reference}
 for(const patch of [{level:'none' as const},{country:'UG'},{reference:''},{reference:'other-job'},{legalName:'Other Name'}])
   assert.throws(()=>bindNairaPayer(i.owner,{...identity,...patch},evidence))
 for(const patch of [{owner:'other'},{number:'test-job'},{number:'',secondary_id_number:'00000000000'}])
   assert.throws(()=>bindNairaPayer(i.owner,identity,{...evidence,...patch}))
})

test('recover a fee-inclusive NGN order only when both principal and total reconcile',()=>{
 const intent={...i,amountNgn:'2000',rate:'1490.35000000'}
 const providerAccount={...a,payerAmount:undefined,amountToTransfer:'2039.8'}
 const raw={...order,rate:'1490.35',amount:'1.341967',senderFee:'0.0067',transactionFee:'0.02',status:'pending',providerAccount}
 assert.equal(instructions(intent,raw).payerAmount,'2039.8')
 for(const patch of [{senderFee:undefined},{transactionFee:'0'},{amount:'1.35'},{rate:'1500'},
  {providerAccount:{...providerAccount,amountToTransfer:'2039.81'}},
  {providerAccount:{...providerAccount,payerAmount:'2100.01'}},
  {providerAccount:{...providerAccount,amountToTransfer:'1999'}}])
  assert.throws(()=>instructions(intent,{...raw,...patch}))
})

test('lookup truncation retains the earlier deadline and rejects changed instructions',()=>{
 const saved={...details,expiresAt:'2099-01-01T00:00:00.463Z'}
 assert.equal(matchingExpiry(saved,details),'2099-01-01T00:00:00.000Z')
 assert.equal(matchingExpiry(details,saved),'2099-01-01T00:00:00.000Z')
 for(const patch of [{expiresAt:'2099-01-01T00:00:01Z'},{expiresAt:'invalid'},{payerAmount:'15101'},{account:'1111111111'},{holder:'Changed'},{bank:'Changed'},{usdc:'9'},{id:'other'}]){
   assert.equal(matchingExpiry(saved,{...details,...patch}),null)
 }
})
