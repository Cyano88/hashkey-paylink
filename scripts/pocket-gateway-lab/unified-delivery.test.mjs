import {encodeAbiParameters,padHex,keccak256,toHex} from 'viem'
import {scanUnifiedDelivery} from '../../api/pocket/gateway-delivery.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
const hash=n=>'0x'+String(n).repeat(64)
const rows=[26,6,5].map((domain,i)=>({domain,source:hash(i+1),units:'200000',cursor:'100',hash:hash(i+4),
 minter:'0x2222222d7164433c4c09b0b0d809a9b52c04c205',token:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',recipient:'0x'+'1'.repeat(40)}))
const logs=rows.map((r,i)=>({address:r.minter,blockNumber:110n,blockHash:hash(8),transactionHash:hash(9),logIndex:i,
 topics:[keccak256(toHex('AttestationUsed(address,address,bytes32,uint32,bytes32,bytes32,uint256)')),padHex(r.token),padHex(r.recipient),r.hash],
 data:encodeAbiParameters(['uint32','bytes32','bytes32','uint256'].map(type=>({type})),[r.domain,r.source,r.source,BigInt(r.units)])}))
const client={getChainId:async()=>8453,getBlock:async()=>({number:120n,hash:hash(8)}),
 getLogs:async({args})=>logs.filter(l=>l.topics[3]===args.transferSpecHash),
 getTransactionReceipt:async()=>({status:'success',transactionHash:hash(9),blockNumber:110n,blockHash:hash(8),logs})}
test('three distinct proofs in one finalized Base transaction',async()=>{
 assert.deepEqual(await scanUnifiedDelivery(rows,'600000',client),{state:'funded',transactions:[hash(9)]})
})
test('partial delivery stays pending with cursor for the missing leg',async()=>{
 const r=await scanUnifiedDelivery(rows,'600000',{...client,getLogs:async q=>q.args.transferSpecHash===rows[2].hash?[]:client.getLogs(q)})
 assert.equal(r.state,'checking')
 assert.equal(r.cursors[rows[2].hash],'121')
})
test('reject wrong domain, total, recipient, duplicated proof or inconsistent receipt',async()=>{
 for(const change of [{domain:6},{recipient:'0x'+'2'.repeat(40)},{hash:rows[0].hash},{units:'200001'},{source:hash(7)}])
  await assert.rejects(scanUnifiedDelivery([...rows.slice(0,2),{...rows[2],...change}],'600000',client))
 await assert.rejects(scanUnifiedDelivery(rows,'600000',{...client,getTransactionReceipt:async()=>({...await client.getTransactionReceipt(),logs:logs.slice(0,2)})}))
})
