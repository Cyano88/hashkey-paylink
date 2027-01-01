import test from 'node:test'
import assert from 'node:assert/strict'
import {reviewServiceCash} from './gateway-services.js'
import {serviceEstimate} from './gateway-unified.js'
import {transferHash} from './gateway-delivery.mjs'
import type {PocketBillsIntent} from './bills-store.js'
import type {EsimIntent} from './esim-orders.js'
const payer='0x'+'1'.repeat(40), treasury='0x'+'2'.repeat(40)
const base={domain:6 as const,depositor:payer,id:'base'}
const arc={domain:26 as const,depositor:'0x'+'3'.repeat(40)}
const links=async()=>({sources:[base,arc],base})
const common={ownerId:'user',network:'base',state:'quoted',txHash:'',asset:'USDC'}
const bill={...common,id:'bill',payerWallet:payer,treasuryAddress:treasury,quoteExpiresAt:200,
 billAmountUsdc:'10',platformFeeUsdc:'0.025',amountUsdc:'10.025'} as PocketBillsIntent
const esim={...common,id:'esim',payer,treasury,expiresAt:200,price:{subtotal:'10',platformFee:'0.025',total:'10.025',currency:'USD'},
 networkFee:'0.1',totalDebit:'10.125'} as EsimIntent

test('both services price exact delivery from Arc to the Base treasury without legacy wallet fees',async()=>{
 const request:typeof fetch=async(url,options)=>{
   const b=JSON.parse(String(options?.body))
   if(String(url).endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map((s:typeof base)=>({...s,balance:s.domain===6?'0':'20'}))})
   assert.ok(String(url).includes('/estimate?'))
   assert.equal(b.length,1)
   const {spec}=b[0]
   assert.equal(spec.sourceDomain,26)
   assert.equal(spec.destinationDomain,6)
   assert.ok(spec.destinationRecipient.endsWith(treasury.slice(2)))
   assert.equal(spec.value,'10025000')
   return Response.json({fees:{token:'USDC',total:'0.01',perIntent:[{domain:26,transferSpecHash:transferHash(spec)}]},
    body:[{burnIntent:{spec,maxBlockHeight:'130',maxFee:'12000'}}]})
 }
 const estimate:typeof serviceEstimate=(sources,kind,amount,to)=>serviceEstimate(sources,kind,amount,to,request)
 for(const service of [{kind:'bill',item:bill},{kind:'esim',item:esim}] as const){
   assert.deepEqual(await reviewServiceCash('user',service,treasury,{links,estimate,now:()=>100}),{
    state:'estimate',id:service.item.id,reviewOnly:true,currency:'USDC',decimals:6,
    subtotal:'10000000',fee:'35000',total:'10035000',maxDebit:'10037000',expiresAt:200})
 }
})

test('refuse stale, mismatched, already started and wrongly priced orders',async()=>{
 let calls=0
 const deps={links,now:()=>100,estimate:async()=>{calls++;return {state:'pending' as const}}}
 for(const patch of [{ownerId:'other'},{asset:'USDT'},{state:'paid'},{submittedTxHash:'hash'},{quoteExpiresAt:100},
   {treasuryAddress:payer},{amountUsdc:'11'},{payerWallet:treasury}]){
  await assert.rejects(reviewServiceCash('user',{kind:'bill',item:{...bill,...patch} as PocketBillsIntent},treasury,deps))
 }
 for(const patch of [{txHash:'hash'},{paymentKey:'started'},{expiresAt:80},{challengeId:'started'}]){
  await assert.rejects(reviewServiceCash('user',{kind:'esim',item:{...esim,...patch}},treasury,deps))
 }
 assert.equal(calls,0)
 let clock=99
 await assert.rejects(reviewServiceCash('user',{kind:'bill',item:bill},treasury,{...deps,now:()=>clock+=60}))
 assert.equal(calls,1)
})

test('independent accounts can review their own Bills and eSIM quotes only',async()=>{
 for(const owner of ['first','second']){
  const deps={links,now:()=>100,estimate:async()=>({state:'estimate' as const,credit:'10025000',estimatedFee:'1000',maxDebit:'10026000'})}
  for(const service of [{kind:'bill' as const,item:{...bill,ownerId:owner}},{kind:'esim' as const,item:{...esim,ownerId:owner}}]){
   assert.equal((await reviewServiceCash(owner,service,treasury,deps)).state,'estimate')
   await assert.rejects(reviewServiceCash(owner==='first'?'second':'first',service,treasury,deps))
  }
 }
})
