import assert from 'node:assert/strict'
import {renewExpiredBankReference} from '../api/pocket/bank-renewal.ts'
const req={reference:'ngpos-test',amount:'1000',token:'USDC',currency:'NGN',refundAddress:'0x'+'a'.repeat(40),bankCode:'bank',accountNumber:'0000000000'}
const old={id:'old',reference:req.reference,status:'expired',amount:'1',rate:'1000',providerAccount:{validUntil:new Date(Date.now()-60000).toISOString()},amountPaid:'0',amountReturned:'0',percentSettled:'0',transactionLogs:[{status:'order_initiated',tx_hash:''}],source:{currency:'USDC',network:'base',type:'crypto',refundAddress:req.refundAddress},destination:{currency:'NGN',type:'fiat',recipient:{institution:'bank',accountIdentifier:req.accountNumber}}}
let creates=0
const run=(o=old,r=req)=>renewExpiredBankReference(r,async()=>o,async ref=>{creates++;return ref})
const ref=await run()
assert.notEqual(ref,req.reference)
assert.equal(await run(),ref)
for(const change of [{status:'initiated'},{amountPaid:'1'},{percentSettled:1},{amountReturned:1},{amountPaid:null},{transactionLogs:[{status:'order_initiated',tx_hash:'hash'}]},{reference:'other'},{providerAccount:{validUntil:new Date(Date.now()+60000).toISOString()}}])await assert.rejects(run({...old,...change}))
for(const change of [{amount:'1010'},{bankCode:'other'},{accountNumber:'other'},{token:'USDT'},{currency:'KES'},{refundAddress:'other'}])await assert.rejects(run(old,{...req,...change}))
await assert.rejects(run(null))
assert.equal(creates,2)
console.log('PASS only verified expired and unpaid matching orders renew, deterministic replacement, missing or inconsistent evidence blocked')
