import test from 'node:test'
import assert from 'node:assert/strict'
import {cashBridgeRoute} from '../api/pocket/cross-bridge-provider.ts'
import {createCrossBridgeHandler} from '../api/pocket/cross-bridge-api.ts'
test('cash funding restricts Arc and preserves legacy Base routes',()=>{
 for(const source of ['xlayer','bsc','solana']){
  assert.equal(cashBridgeRoute(source,'arc','USDC'),true)
  assert.equal(cashBridgeRoute(source,'base','USDC'),true)
  assert.equal(cashBridgeRoute(source,'arc','EURC'),false)
  assert.equal(cashBridgeRoute(source,'solana','USDC'),false)
 }
 for(const source of ['base','celo','arc'])assert.equal(cashBridgeRoute(source,'arc','USDC'),false)
})
test('block a new quote or approval before dispatch when Gateway is unavailable',async()=>{
 const input={purpose:'cash',source:'bsc',destination:'arc',from:'USDC',to:'USDC'}
 let checks=0,dispatches=0
 const api=createCrossBridgeHandler({identity:async()=>({userId:'owner'}),enabled:()=>true,durable:()=>true,canFundArc:async()=>{checks++;return false},open:async()=>({quote:{input}}),quote:async()=>{dispatches++},runtime:()=>{dispatches++}})
 for(const action of ['quote','prepare']){
  const res={setHeader(){},status(n){this.code=n;return this},json(data){this.data=data}}
  await api({method:'POST',body:{...input,amount:'10',quoteToken:'x',action}},res)
  assert.equal(res.code,409)
  assert.match(res.data.error,/Arc wallet/)
 }
 assert.equal(checks,2)
 assert.equal(dispatches,0)
})

test('Arc cash requests reach the quote provider with the exact asset and source units',async()=>{
 for(const [source,from,amountUnits] of [['solana','SOL','1250000000'],['solana','USDC','1250000'],['bsc','BNB','1250000000000000000'],['xlayer','OKB','1250000000000000000']]){
  const calls=[]
  const api=createCrossBridgeHandler({identity:async()=>({userId:'owner'}),enabled:()=>true,durable:()=>true,canFundArc:async owner=>owner==='owner',quote:async input=>{calls.push(input);throw Object.assign(Error('provider offline'),{status:503})}})
  const res={setHeader(){},status(n){this.code=n;return this},json(data){this.data=data}}
  await api({method:'POST',body:{action:'quote',purpose:'cash',source,destination:'arc',from,to:'USDC',amount:'1.25'}},res)
  assert.equal(calls.length,1)
  const q=calls[0]
  assert.deepEqual([q.ownerId,q.purpose,q.source,q.from,q.destination,q.to,q.amountUnits],['owner','cash',source,from,'arc','USDC',amountUnits])
  assert.equal(res.code,503)
 }
})
