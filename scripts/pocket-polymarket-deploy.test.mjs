import test from 'node:test'
import assert from 'node:assert/strict'
import {activateDeposit} from '../api/pocket/polymarket-deploy.ts'
const owner='0x'+'1'.repeat(40),deposit={address:'0x'+'2'.repeat(40),deployed:false}
function fixture(){
 let row,calls=0
 const store={read:async()=>row,write:async(_,fn)=>row=fn(row)}
 const run=(response,lookup)=>activateDeposit(owner,deposit,store,async address=>{
  assert.equal(address,owner)
  return async()=>{calls++;return response()}
 },lookup??(async()=>Response.json([])))
 return {run,store,calls:()=>calls,row:()=>row}
}
test('existing code and concurrent activation cannot deploy twice',async()=>{
 const f=fixture()
 assert.equal(await activateDeposit(owner,{...deposit,deployed:true},f.store),'ready')
 const send=()=>Response.json({transactionID:'fixture'})
 assert.deepEqual(await Promise.all([f.run(send),f.run(send)]),['pending','pending'])
 assert.equal(f.calls(),1)
 assert.equal(f.row().id,'fixture')
 assert.equal(await f.run(send,async()=>Response.json([{transactionID:'fixture',state:'STATE_CONFIRMED'}])),'pending')
 assert.equal(f.calls(),1)
})
test('lost relay response blocks blind replay',async()=>{
 const f=fixture()
 assert.equal(await f.run(()=>{throw Error()}),'pending')
 assert.equal(await f.run(()=>Response.json({})),'pending')
 assert.equal(f.calls(),1)
})
test('only a matched failure permits a later retry',async()=>{
 const f=fixture(),send=()=>Response.json({transactionID:'fixture'})
 await f.run(send)
 assert.equal(await f.run(send,async()=>Response.json([{transactionID:'different',state:'STATE_FAILED'}])),'pending')
 assert.equal(await f.run(send,async()=>Response.json([{transactionID:'fixture',state:'STATE_FAILED'}])),'rejected')
 assert.equal(f.calls(),1)
 assert.equal(await f.run(()=>new Response(null,{status:403})),'rejected')
 assert.equal(f.calls(),2)
})
test('production request builder only creates derived wallet, no transfer or approval',async()=>{
 const f=fixture(),original=globalThis.fetch
 const vars=['POLYMARKET_BUILDER_API_KEY','POLYMARKET_BUILDER_SECRET','POLYMARKET_BUILDER_PASSPHRASE']
 const prior=vars.map(k=>process.env[k])
 let captured
 try{
  for(const k of vars)process.env[k]='dGVzdA=='
  globalThis.fetch=async(url,opts)=>{captured={url,method:opts.method,body:JSON.parse(opts.body)};return Response.json({transactionID:'fixture'})}
  await activateDeposit(owner,deposit,f.store)
  assert.deepEqual(captured,{url:'https://relayer-v2.polymarket.com/submit',method:'POST',body:{type:'WALLET-CREATE',from:owner,to:'0x00000000000Fb5C9ADea0298D729A0CB3823Cc07'}})
 }finally{
  globalThis.fetch=original
  vars.forEach((k,i)=>{if(prior[i]===undefined)delete process.env[k];else process.env[k]=prior[i]})
 }
})
