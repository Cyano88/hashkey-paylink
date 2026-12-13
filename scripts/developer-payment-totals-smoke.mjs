import assert from 'node:assert/strict'
import {paymentTotals} from '../api/developer-payment-totals.ts'
const projectId='dev_fixture123'
const row=(recordId,status,amount,asset='USDC')=>({recordId,status,amount,asset,product:'checkout'})
const read=async input=>{
 assert.equal(input.projectId,projectId)
 return input.cursor?{payments:[row('b','paid','0.2'),row('d','paid','1','USDT'),row('c','paid','0.1'),row('e','unknown','7')],nextCursor:null}
 :{payments:[row('a','pending','120'),row('b','paid','0.2'),row('f','refunded','55')],nextCursor:'next'}
}
const data=await paymentTotals(projectId,read)
assert.deepEqual(data,{orders:6,incomplete:true,paidUsd:'1.30',volume:[{asset:'USDC',amount:'0.3'},{asset:'USDT',amount:'1'}]})
const book={plan:{projectId,paymentId:'market',amountUnits:'200000',asset:'USDC'},operations:[{kind:'refund',status:'settled',units:'50000'}],fundingEvidence:'e',collectionProof:{evidenceId:'e'},collectionStatus:'finalized',collectionCheckout:{checkoutId:'b'}}
const market=await paymentTotals(projectId,read,{books:[book,{...book,plan:{...book.plan,projectId:'another'}}]})
assert.equal(market.orders,6)
assert.equal(market.volume.find(item=>item.asset==='USDC').amount,'0.25')
assert.equal((await paymentTotals(projectId,read,{books:[{...book,collectionCheckout:{checkoutId:'f'}}]})).volume.find(item=>item.asset==='USDC').amount,'0.3')
assert.deepEqual(await paymentTotals(projectId,async()=>({payments:[],nextCursor:null})),{orders:0,paidUsd:'0.00',volume:[],incomplete:false})
const prices=await paymentTotals(projectId,async()=>({payments:[row('u','paid','4.510012'),row('t','paid','7.5','USDT'),{...row('s','paid','0.00005','NVDAx'),checkoutUsd:'0.0098'}],nextCursor:null}))
assert.equal(prices.paidUsd,'12.02')
assert.equal(market.paidUsd,'1.25')
const unknown=await paymentTotals(projectId,async()=>({payments:[row('s','paid','100','NVDAx')],nextCursor:null}))
assert.equal(unknown.paidUsd,null)
assert.equal(unknown.incomplete,true)
console.log('PASS full pagination, deduplication, currency precision, refund handling, marketplace overlap, project isolation and empty state')
