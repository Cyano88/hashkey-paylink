import {test} from 'node:test'
import assert from 'node:assert/strict'
import {padHex,keccak256,toHex} from 'viem'
import {verifyBankReturn} from '../../api/pocket/gateway-bank-refund.mjs'
const hash=n=>'0x'+String(n).repeat(64)
const address=n=>'0x'+String(n).repeat(40)
const order={paycrest_order_id:'test',source_network:'base',source_token:'USDC',refund_address:address(1),receive_address:address(2),amount_usdc:'1'}
const detail={id:'test',status:'expired',amountReturned:'0.98',refundAddress:address(1),txHash:hash(9),transactionLogs:[{status:'order_refunded',tx_hash:hash(3)}]}
const log={blockHash:hash(4),transactionHash:hash(3),address:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',topics:[keccak256(toHex('Transfer(address,address,uint256)')),padHex(address(2)),padHex(address(1))],data:toHex(980000n,{size:32})}
const client={getChainId:async()=>8453,getBlock:async()=>({number:101n,hash:hash(4)}),getTransactionReceipt:async({hash:h})=>({transactionHash:h,blockNumber:100n,status:'success',blockHash:hash(4),logs:[log]})}
test('expired order may have a finalized late return, ignore webhook hash',async()=>{
 assert.deepEqual(await verifyBankReturn(order,detail,client),{state:'refunded',transaction:hash(3),amountReturned:'0.98'})
})
test('require exact token transfer, owner, log, amount and finality',async()=>{
 for(const change of [{transactionLogs:[]},{transactionLogs:[...detail.transactionLogs,...detail.transactionLogs]},{amountReturned:'0.97'},{id:'different'},{refundAddress:address(2)},{status:'refunded'}])
  assert.equal((await verifyBankReturn(order,{...detail,...change},client)).state,'verify-refund')
 for(const change of [{getChainId:async()=>1},{getBlock:async()=>({number:99n})},{getBlock:async()=>({number:105n,hash:hash(5)})},{getTransactionReceipt:async()=>{throw Error('timeout')}}])
  assert.equal((await verifyBankReturn(order,detail,{...client,...change})).state,'verify-refund')
 for(const change of [{removed:true},{address:address(4)},{transactionHash:hash(9)},{topics:[log.topics[0],padHex(address(1)),padHex(address(2))]}])
  assert.equal((await verifyBankReturn(order,detail,{...client,getTransactionReceipt:async p=>({...await client.getTransactionReceipt(p),logs:[{...log,...change}]})})).state,'verify-refund')
})