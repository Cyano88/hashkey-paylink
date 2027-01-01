const {test}=require('node:test')
const assert=require('node:assert/strict')
const {transformSync}=require('esbuild')
const {readFileSync}=require('node:fs')
const {padHex}=require('viem')
const recipient='0x'+'a'.repeat(40)
function fixture(){
 const calls={orders:0,executions:0}
 const mocks={
  viem:require('viem'),
  './gateway-review.js':{bankGatewayRuntime:()=>({ready:true,journal:{bankUsed:async()=>false}})},
  './gateway-send.js':{cashReviewKey:async()=>Buffer.alloc(32)},
  './gateway-multi.mjs':{validBankQuote:()=>true},
  '../paycrest-pos.js':{getPaycrestPosOrder:async id=>{
   calls.orders++
   return {source:'bank-withdraw',intent_id:id,paycrest_order_id:'provider',receive_address:recipient,refund_address:'refund'}
  }},
  './payment-execution-intents.js':{paymentExecutionRepository:{findByResource:async()=>{
   calls.executions++
   return {ownerId:'owner',providerReference:'provider',metadata:{funding:'gateway-direct',bankReceive:recipient,bankRefund:'refund',bankPrincipal:'5'}}
  }}},
  './gateway-bank-direct.mjs':{directBankGateway:(owner,id,chain,{readOwned})=>({
   review:async()=>{
    const {order}=await readOwned(owner,id)
    return {legs:[{data:{message:{spec:{destinationRecipient:padHex(order.receive_address,{size:32})}}}}]}
   },
   confirm:async()=>{await readOwned(owner,id);await readOwned(owner,id)}
  })}
 }
 const mod={exports:{}}
 const {code}=transformSync(readFileSync('api/pocket/gateway-bank-pilot.mjs','utf8'),{format:'cjs'})
 new Function('require','module','exports',code)(id=>mocks[id]||{},mod,mod.exports)
 return {calls,action:mod.exports.directAction,include:mod.exports.includeBankReview}
}
test('inline review is opt-in, owner bound and cannot dispatch',async()=>{
 const {include,calls}=fixture()
 const order={intentId:'id'}
 for(const source of [undefined,'cashConfirm',{action:'cashConfirm'}])assert.equal(await include('owner',order,source),order)
 assert.deepEqual(calls,{orders:0,executions:0})
 for(const source of ['base','arc']){
  const result=await include('owner',order,source)
  assert.equal(result.cashReview.sourceChain,source)
  assert.equal(result.intentId,'id')
 }
 assert.deepEqual(await include('other',order,'base'),{...order,cashReviewError:'review'})
})
const body={action:'cashReview',intent_id:'id',sourceChain:'base'}
test('one owner-bound snapshot per bank review, never cached between requests',async()=>{
 const {action,calls}=fixture()
 for(const sourceChain of ['base','arc'])await action('owner',{...body,sourceChain})
 assert.deepEqual(calls,{orders:2,executions:2})
 await assert.rejects(action('other',body))
})
test('confirmation still re-reads ownership on every validation',async()=>{
 const {action,calls}=fixture()
 await action('owner',{...body,action:'cashConfirm',userToken:'fixture',approval:'fixture',signature:'fixture',token:'fixture'})
 assert.deepEqual(calls,{orders:3,executions:3})
})
