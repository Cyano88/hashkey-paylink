import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createSolanaReadFetch} from '../api/solana-read.ts'
import {Connection} from '@solana/web3.js'
const init=n=>({body:JSON.stringify(Array.from({length:n},(_,id)=>({jsonrpc:'2.0',id,method:'getTransaction',params:['sig'+id]})))})
const entry=({id,params})=>({jsonrpc:'2.0',id,result:{transaction:{signatures:[params[0]]}}})
const error={jsonrpc:'2.0',id:null,error:{code:-32600,message:'batch unavailable'}}
function setup(fn){
 let clock=0
 const calls=[]
 const read=createSolanaReadFetch(async(url,{body})=>{
  const data=JSON.parse(body)
  calls.push(Array.isArray(data)?data.length:'single')
  return Response.json(fn(data))
 },()=>clock,()=> 'https://fixture.invalid')
 return {calls,read:(n,signal)=>read('ignored',{...init(n),signal}),fetch:read,advance:t=>clock+=t}
}
test('preserve order by id even when a provider reverses a batch',async()=>{
 const x=setup(data=>data.map(entry).reverse())
 assert.deepEqual((await (await x.read(3)).json()).map(r=>r.id),[0,1,2])
 assert.deepEqual(x.calls,[3])
})
test('batch rejection uses a bounded compatibility window and retries batches after cooldown',async()=>{
 const x=setup(data=>Array.isArray(data)?error:entry(data))
 assert.equal((await (await x.read(2)).json()).length,2)
 await x.read(2);x.advance(60001);await x.read(2)
 assert.deepEqual(x.calls,[2,'single','single','single','single',2,'single','single'])
})
test('SDK gets a correctly shaped array even for one request',async()=>{
 const x=setup(data=>({jsonrpc:'2.0',id:data.id,result:null}))
 const conn=new Connection('https://fixture.invalid',{fetch:x.fetch,disableRetryOnRateLimit:true})
 assert.deepEqual(await conn.getParsedTransactions(['example'],{commitment:'confirmed',maxSupportedTransactionVersion:0}),[null])
 assert.deepEqual(x.calls,['single'])
})
test('single failure stops immediately, pauses retries, preserves other methods',async()=>{
 const x=setup(a=>a.method==='getSlot'?{id:a.id,result:12}:error)
 await assert.rejects(x.read(20));await assert.rejects(x.read(20))
 assert.deepEqual(x.calls,[20,'single'])
 assert.equal((await (await x.fetch('ignored',{body:JSON.stringify({jsonrpc:'2.0',method:'getSlot',id:1})})).json()).result,12)
 x.advance(15001);await assert.rejects(x.read(1));assert.equal(x.calls.length,4)
})
test('mismatched signatures and incomplete rows never become successful activity',async()=>{
 for(const fn of [()=>({id:0,result:{transaction:{signatures:['wrong']}}}),()=>({id:0}),()=>({id:9,result:null})]){
  const x=setup(fn);await assert.rejects(x.read(1))
 }
})
test('compatibility reads count against the existing 120 per minute budget',async()=>{
 const x=setup(a=>Array.isArray(a)?error:entry(a))
 for(let i=0;i<5;i++)await x.read(20)
 await assert.rejects(x.read(1),e=>e.reason==='capacity')
 assert.equal(x.calls.reduce((s,c)=>s+(c==='single'?1:c),0),120)
})
test('abort during fallback stops the next read',async()=>{
 const ctrl=new AbortController()
 const x=setup(a=>{if(Array.isArray(a))return error;ctrl.abort();return entry(a)})
 await assert.rejects(x.read(20,ctrl.signal));assert.deepEqual(x.calls,[20,'single'])
})
test('malformed transaction requests are never forwarded',async()=>{
 const x=setup(entry)
 await assert.rejects(x.fetch('ignored',{body:JSON.stringify([{method:'getTransaction',id:1}])}),{reason:'scope'})
 assert.equal(x.calls.length,0)
})
