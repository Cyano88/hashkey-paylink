import {encodeAbiParameters,padHex,keccak256,toHex} from 'viem'
import {scanUnifiedDelivery,deliveryBatch} from '../../api/pocket/gateway-delivery.mjs'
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
const paidRow={...rows[0],bankRevision:'paid'}
function paidReceipt(i=1){
 const tx=hash(i),blockNumber=110n+BigInt(i),blockHash=hash(i+4)
 const proof={...logs[0],blockNumber,transactionHash:tx,blockHash}
 const mint={...proof,logIndex:1,address:paidRow.token,data:toHex(200000n,{size:32}),
  topics:[keccak256(toHex('Transfer(address,address,uint256)')),padHex('0x00'),padHex(paidRow.recipient)]}
 return {status:'success',transactionHash:tx,blockNumber,blockHash,logs:[proof,mint]}
}
test('three paid transfers share Base reads and skip all range scans',async()=>{
 const count={chain:0,head:0,blocks:0,receipts:0,logs:0}
 const rpc={
  async getChainId(){count.chain++;return 8453},
  async getBlock(q){
   if(q.blockTag){assert.equal(q.blockTag,'finalized');count.head++;return {number:120n}}
   count.blocks++;return {hash:hash(Number(q.blockNumber)-106)}
  },
  async getTransactionReceipt({hash}){count.receipts++;return paidReceipt(Number(hash[2]))},
  async getLogs(){count.logs++;throw Error('unexpected log scan')}
 }
 const scan=deliveryBatch(rpc)
 assert.equal(count.chain,0)
 for(const i of [1,2,3]){
  const result=await scan([paidRow],'200000',[hash(i)])
  assert.deepEqual(result,{state:'funded',transactions:[hash(i)]})
 }
 assert.deepEqual(count,{chain:1,head:1,blocks:3,receipts:3,logs:0})
 await scan([paidRow],'200000',[hash(1)])
 assert.equal(count.blocks,3);assert.equal(count.receipts,3)
 await deliveryBatch(rpc)([paidRow],'200000',[hash(1)])
 assert.equal(count.chain,2);assert.equal(count.head,2)
})
test('stored bank hash requires a successful, canonical, finalized receipt and exact mint',async()=>{
 const good=paidReceipt(),[proof,mint]=good.logs
 const verify=(receipt,head=120n,block=good.blockHash)=>deliveryBatch({
  ...client,getLogs:async()=>{throw Error('unexpected range scan')},
  getBlock:async q=>q.blockTag?{number:head}:{hash:block},
  getTransactionReceipt:async()=>receipt
 })([paidRow],'200000',[good.transactionHash])
 assert.equal((await verify(good,110n)).state,'checking')
 await assert.rejects(verify(good,120n,hash(0)))
 for(const bad of [null,{...good,status:'reverted'},{...good,transactionHash:hash(2)},
   ...[[proof],[mint],[proof,proof,mint],[proof,mint,mint],[{...proof,removed:true},mint],
   [proof,{...mint,data:toHex(1n,{size:32})}],[proof,{...mint,topics:[...mint.topics.slice(0,2),hash(2)]}],
   [proof,{...mint,blockHash:hash(4)}],[{...proof,transactionHash:hash(3)},mint]].map(logs=>({...good,logs}))]){
  await assert.rejects(verify(bad))
 }
 await assert.rejects(deliveryBatch(client)([rows[0]],'200000',[hash(1)]))
 await assert.rejects(deliveryBatch(client)([paidRow],'200000',[]))
})
test('Arc destination requires Arc finality and the signed Arc USDC mint',async()=>{
 const row={...rows[0],destinationDomain:26,token:'0x3600000000000000000000000000000000000000'}
 const event={...logs[0],topics:logs[0].topics.map((topic,i)=>i===1?padHex(row.token):topic)}
 const arc={...client,getChainId:async()=>5042,getLogs:async()=>[event],getTransactionReceipt:async()=>({...await client.getTransactionReceipt(),logs:[event]})}
 assert.deepEqual(await deliveryBatch(arc)([row],row.units),{state:'funded',transactions:[hash(9)]})
 await assert.rejects(deliveryBatch(client)([row],row.units))
 await assert.rejects(deliveryBatch(arc)([{...row,bankRevision:'paid'}],row.units))
 await assert.rejects(deliveryBatch(arc)([{...row,token:rows[0].token}],row.units))
 await assert.rejects(deliveryBatch(arc)([{...row,recipient:'0x'+'2'.repeat(40)}],row.units))
})
