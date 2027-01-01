import {test} from 'node:test'
import assert from 'node:assert/strict'
import {authorizeCashContinuation as authorize,cashBinding,verifiedCashSource} from '../../api/pocket/cash-continuation.ts'
const token='A'.repeat(42)
for(const kind of ['stable','swap','sol'])test('Bound completion '+kind,async()=>{
 const sol=kind==='sol',chain=sol?'arc':'base'
 const auth='cash:'+kind+':id:'+token
 const row={chain,owner:'owner',wallet:'0xabc',credit:'990000',fee:'10000',fast:!sol,fixed:sol,ref:sol?'id':undefined}
 const source={binding:cashBinding(token),owner:'owner',wallet:'0xABC',network:chain,units:'1000000'}
 const read=async(owner,k,id)=>owner==='owner'&&k===kind&&id==='id'?source:undefined
 const ref=sol?'id':kind+':id'
 assert.equal(await verifiedCashSource('owner','0xabc',chain,ref,'1000000',read),true)
 assert.equal(await verifiedCashSource('owner','0xabc',chain,ref,'999999',read),false)
 assert.equal(await verifiedCashSource('owner','0xaaa',chain,ref,'1000000',read),false)
 let checks=0
 const once=async()=>++checks===1
 for(const patch of [{owner:'other'},{wallet:'another'},{fee:'9999'},{credit:'990001'},{credit:'0',fee:'1000000'},{chain:sol?'base':'arc'},sol?{ref:'another'}:{fast:false}]){
  assert.equal(await authorize(auth,{...row,...patch},read,once),false)
 }
 for(const a of [token,auth+'B',auth.replace(':id:',':other:')])assert.equal(await authorize(a,row,read,once),false)
 assert.equal(checks,0)
 assert.equal(await authorize(auth,row,read,async()=>false),false)
 assert.equal(await authorize(auth,row,read,once),true)
 assert.equal(await authorize(auth,row,read,once),false)
})

test('Only an exact confirmed Polygon cash transfer to Arc can resume',async()=>{
 const ref='0x'+'b'.repeat(64)
 const row={ownerId:'owner',status:'completed',metadata:{gatewayFunding:'true',source:'polygon',destination:'arc',txHash:ref,amount:'1',destinationTxHash:'0x'+'a'.repeat(64)}}
 const check=(overrides={},metadata={})=>verifiedCashSource('owner','wallet','arc',ref,'1000000',undefined,async(owner,key,action)=>
  owner==='owner'&&action==='wallet.bridge'&&key==='pocket:bridge:polygon:'+ref?{...row,...overrides,metadata:{...row.metadata,...metadata}}:undefined)
 assert.equal(await check(),true)
 for(const bad of [{ownerId:'other'},{status:'submitted'}])assert.equal(await check(bad),false)
 for(const bad of [{source:'base'},{destination:'base'},{gatewayFunding:'false'},{amount:'2'},{destinationTxHash:''}])assert.equal(await check({},bad),false)
})
