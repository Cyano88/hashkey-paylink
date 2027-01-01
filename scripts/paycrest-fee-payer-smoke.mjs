import {build} from 'esbuild'
import {parseUnits,formatUnits} from 'viem'
import assert from 'node:assert/strict'
import {assertPocketProfileFee} from '../api/pocket/xpay-fee.ts'
for(const token of ['USDC','USDT']){
 const sample={amount:'10',senderFee:'0.05',senderFeePercent:'0.5',transactionFee:'0.02',providerAccount:{amountToTransfer:'10.07',currency:token}}
 assertPocketProfileFee(sample,token)
 assertPocketProfileFee({...sample,amount:'12000',senderFee:'50',providerAccount:{amountToTransfer:'12050.02',currency:token}},token)
 for(const patch of [{senderFeePercent:'0.51'},{senderFee:'0.1'},{transactionFee:undefined},{providerAccount:{amountToTransfer:'10.12',currency:token}},{senderFeeAddress:'0x'+'9'.repeat(40)}]){
  assert.throws(()=>assertPocketProfileFee({...sample,...patch},token),/bank fee/)
 }
}
const store=new Map();globalThis.__feePayerStore=store
const mocks={
 'render-durable-store':`export const queryDurablePostgres=async()=>({rowCount:0});export const hasRenderDurableStore=()=>true;export const readDurableJson=async (k,path=[])=>path.reduce((v,key)=>v?.[key],globalThis.__feePayerStore.get(k));export const mutateDurableJson=async(k,f)=>{const v=await f(globalThis.__feePayerStore.get(k));globalThis.__feePayerStore.set(k,v);return v}`,
 'pos-payment-executions':`export const syncPosSettlementExecutionByResource=async()=>{}`,
 'hosted-checkouts':`export const markHostedCheckoutNairaPayout=async()=>{throw Error('Unexpected hosted checkout mutation')}`,
 'paycrest-reconcile':`export const reconcilePaycrestOrderPayment=async()=>{throw Error('Unexpected reconciliation')}`,
}
const bundle=await build({entryPoints:['api/paycrest-pos.ts'],bundle:true,write:false,format:'esm',platform:'node',packages:'external',plugins:[{name:'isolated-storage',setup(b){b.onResolve({filter:/(render-durable-store|pos-payment-executions|hosted-checkouts|paycrest-reconcile)\.js$/},a=>({path:Object.keys(mocks).find(k=>a.path.includes(k)),namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:mocks[a.path],loader:'js'}))}}]})
const {mkdir,writeFile}=await import('node:fs/promises');await mkdir('.codex-temp',{recursive:true});await writeFile('.codex-temp/paycrest-fee-payer-fixture.mjs',bundle.outputFiles[0].text)
const oldFetch=globalThis.fetch,oldKey=process.env.PAYCREST_API_KEY
process.env.PAYCREST_API_KEY='fixture-only'
let payload,forceNetFee=false
globalThis.fetch=async(url,init)=>{
 assert.equal(new URL(url).pathname,'/v2/sender/orders');assert.equal(init.method,'POST')
 payload=JSON.parse(init.body)
 const fullFee=payload.transactionFeePayer==='customer'&&!forceNetFee
 if(payload.amountIn==='crypto'){const fee=forceNetFee?'0':payload.senderFee;return Response.json({status:'success',data:{id:'provider-'+payload.reference,status:'initiated',amount:payload.amount,rate:payload.rate,senderFee:fee,transactionFee:'0.02',source:payload.source,destination:payload.destination,providerAccount:{receiveAddress:'0x'+'2'.repeat(40),amountToTransfer:formatUnits(parseUnits(payload.amount,6)+parseUnits(fee,6)+20000n,6),currency:'USDC',validUntil:new Date(Date.now()+600000).toISOString()}}},{status:201})}
 return Response.json({status:'success',data:{id:'provider-'+payload.reference,status:'initiated',amount:'0.732075',rate:'1365.98',senderFeePercent:'0.5',senderFee:fullFee?'0.0037':'0',transactionFee:'0.02',providerAccount:{receiveAddress:'0x'+'2'.repeat(40),amountToTransfer:fullFee?'0.755775':'0.752075',currency:'USDC',validUntil:new Date(Date.now()+600000).toISOString()}}},{status:201})
}
try{
 const {createPaycrestOfframpOrder,getPaycrestPosOrder}=await import('../.codex-temp/paycrest-fee-payer-fixture.mjs')
 const input={merchantId:'fixture',amountNgn:'1000',estimatedAmountUsdc:'0.732075',bankCode:'FIXTURE',accountNumber:'0000000001',accountName:'FIXTURE',refundAddress:'0x'+'1'.repeat(40),payerName:'FIXTURE'}
 for(const [intentId,source,fiatCurrency,unifiedXPay] of [['ng','bank-withdraw','NGN',false],['ug','bank-withdraw','UGX',false],['xpay','ngpos','NGN',true],['hosted-ng','hosted-checkout','NGN',false],['hosted-ug','hosted-checkout','UGX',false]]){
  const order=await createPaycrestOfframpOrder({...input,intentId,source,fiatCurrency,unifiedXPay})
  assert.equal((await getPaycrestPosOrder(intentId)).amount_usdc,order.amount_usdc)
  if(source==='bank-withdraw') assert.equal(payload.senderFeeAddress,undefined)
  assert.equal(payload.transactionFeePayer,'customer');assert.equal(payload.senderFeePercent,undefined);assert.equal(payload.destination.currency,fiatCurrency)
  assert.equal(order.amount_usdc,source==='bank-withdraw'?'0.755775':'0.732075','Merchant customer total stays fixed; personal withdrawals retain their original policy')
  if(source!=='bank-withdraw'){assert.equal(order.merchant_fees.platformFee,'0.0018');assert.equal(order.merchant_fees.netAmount,'0.710275');assert.equal(order.merchant_fees.networkFee,'0.02')}
 }
 const earlier=new Date(Date.now()+300000).toISOString()
 const short=await createPaycrestOfframpOrder({...input,intentId:'qr-short',source:'ngpos',unifiedXPay:true,paymentExpiresAt:earlier,memo:'VERIFIED PAYER'})
 assert.equal(short.valid_until,earlier);assert.equal(payload.destination.recipient.memo,'VERIFIED PAYER')
 const later=new Date(Date.now()+900000).toISOString()
 const providerShort=await createPaycrestOfframpOrder({...input,intentId:'qr-provider-short',source:'ngpos',unifiedXPay:true,paymentExpiresAt:later})
 assert(Date.parse(providerShort.valid_until)<Date.parse(later),'Provider deadline must win when earlier than 15 minutes')
 await assert.rejects(createPaycrestOfframpOrder({...input,intentId:'qr-expired',source:'ngpos',unifiedXPay:true,paymentExpiresAt:new Date(Date.now()-1000).toISOString()}),/Payment session expired/)
 forceNetFee=true
 for(const source of ['bank-withdraw','hosted-checkout'])await assert.rejects(createPaycrestOfframpOrder({...input,intentId:'bad-'+source,source}),/bank fee could not be verified|bank settlement quote changed/)
 console.log('PASS actual NG/UG bank, hosted local settlement and XPay requests separate personal withdrawals from merchant-paid fees, bind provider funding totals, and reject changed fee responses; no real orders created.')
}finally{globalThis.fetch=oldFetch;if(oldKey===undefined)delete process.env.PAYCREST_API_KEY;else process.env.PAYCREST_API_KEY=oldKey;delete globalThis.__feePayerStore}
