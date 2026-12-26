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
 return {calls,action:mod.exports.directAction}
}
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
