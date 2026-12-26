import assert from 'node:assert/strict'
import {build} from 'esbuild'
const result=await build({entryPoints:['api/pocket/spending-limits.ts'],write:false,bundle:true,platform:'node',format:'esm',plugins:[{name:'capacity',setup(b){
 b.onResolve({filter:/privy-circle-link|paycrest-pos/},a=>({path:a.path,namespace:'test'}))
 b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:`export const verifiedPrivyUser=()=>{};
 export const getPaycrestOfframpRate=async q=>{globalThis.probes.push(q.amount);if(q.fiat==='KES')throw Error('unavailable');return 100}
 export const resolvePaycrestOfframpAvailability=async q=>{globalThis.searches++;return {availableUsdc:'42',rate:100}}`}))
}}]})
globalThis.probes=[];globalThis.searches=0
const {readPocketBankPayoutLimit:read}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'))
const rates=new Map()
await Promise.all([read('NGN',706118,undefined,rates,true),read('NGN',909999,undefined,rates)])
assert.deepEqual(globalThis.probes,['1'])
assert.equal((await read('NGN',1000001,undefined,rates)).maxUsdc,2)
await read('TZS',806118,undefined,rates)
await read('NGN',706118,undefined,new Map())
rates.get('NGN:1').until=0
await read('NGN',706118,undefined,rates)
assert.deepEqual(globalThis.probes,['1','2','1','1','1'])
await assert.rejects(read('KES',1000000,undefined,rates,true))
await assert.rejects(read('UGX',11000000000,undefined,rates,true))
assert.equal(globalThis.searches,0)
globalThis.probes=[]
const now=Date.now()
const quote={source:'paycrest',side:'sell',currency:'TZS',amount:'1',rate:2500,quotedAt:now,expiresAt:now+60000,stale:false}
assert.equal((await read('TZS',706118,quote)).ngnEquivalent,2500)
assert.deepEqual(globalThis.probes,[])
for(const change of [{asset:'USDT'},{currency:'NGN'},{amount:'2'},{quotedAt:now-6000},{stale:true},{expiresAt:0},{rate:0},{side:'buy'},{source:'client'}]){
 assert.equal((await read('TZS',706118,{...quote,...change})).ngnEquivalent,100)
}
assert.equal(globalThis.probes.length,9)
globalThis.probes=[]
assert.equal((await read('NGN',706118)).maxUsdc,1)
assert.equal(globalThis.searches,0)
assert.equal((await read('NGN',1000001)).maxUsdc,2)
assert.equal((await read('NGN')).maxUsdc,42)
assert.equal((await read('NGN',50000000)).maxUsdc,42)
assert.equal((await read('KES',1000000)).maxUsdc,42)
assert.equal((await read('UGX',11000000000)).maxUsdc,42)
assert.deepEqual(globalThis.probes,['1','2','1'])
console.log('PASS size-specific check, ceiling, cold failure fallback, warm limits and isolation')
