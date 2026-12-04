import assert from 'node:assert/strict'
import {encodeEventTopics,encodeAbiParameters,zeroAddress} from 'viem'
import {entryPoint07Abi} from 'viem/account-abstraction'
import {celoDispatchRef,confirmedCeloFailure} from '../api/checkout-celo-outcome.ts'
import {XLAYER_ENTRY_POINT as entry} from '../api/pocket/xlayer-sponsored-cost.ts'
const transaction='0x'+'12'.repeat(32),operation='0x'+'34'.repeat(32),block='0x'+'56'.repeat(32),sender='0x'+'78'.repeat(20)
const ref=celoDispatchRef('wallet1',{caip2:'eip155:42220',hash:transaction,user_operation_hash:operation})
assert.equal(celoDispatchRef('wallet1',{caip2:'eip155:1',hash:transaction}),undefined)
const topics=encodeEventTopics({abi:entryPoint07Abi,eventName:'UserOperationEvent',args:{sender,userOpHash:operation,paymaster:zeroAddress}})
const data=success=>encodeAbiParameters([{type:'uint256'},{type:'bool'},{type:'uint256'},{type:'uint256'}],[0n,success,1n,1n])
let final=7n,canonical=block
const log={topics,address:entry,data:data(false),removed:false}
const receipt={transactionHash:transaction,to:entry,blockNumber:7n,blockHash:block,status:'success',logs:[log]}
const client={getChainId:async()=>42220,getTransactionReceipt:async()=>receipt,getBlock:async args=>args.blockTag?{number:final}:{hash:canonical}}
const check=()=>confirmedCeloFailure(ref,sender,client)
assert.equal(await check(),true)
final=6n;assert.equal(await check(),false);final=7n
canonical=operation;assert.equal(await check(),false);canonical=block
assert.equal(await confirmedCeloFailure(ref,zeroAddress,client),false)
assert.equal(await confirmedCeloFailure({...ref,operation:block},sender,client),false)
log.data=data(true);assert.equal(await check(),false)
receipt.status='reverted';assert.equal(await check(),false)
console.log('PASS finalized Celo failure, wrong chain response, wallet, operation, success, reorg and nonfinal receipts.')
