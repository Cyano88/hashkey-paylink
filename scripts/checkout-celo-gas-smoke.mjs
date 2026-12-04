import assert from 'node:assert/strict'
import {decodeFunctionData,erc20Abi} from 'viem'
import {celoCheckoutCalls,prepareCeloCheckoutGas} from '../api/checkout-celo-gas.ts'
import {POCKET_CELO} from '../src/pocket/lib/pocketCelo.ts'
const payer='0x'+'1'.repeat(40),recipient='0x'+'2'.repeat(40),reactor='0x'+'3'.repeat(40)
let clock=Date.now()
const expiresAt=new Date(clock+60000).toISOString(),order={id:'order1',recipient,amount:'2000',expiresAt}
const firm={reactor,swapData:'0x01234567',review:{payer,orderId:order.id,rfqId:'rfq_fixture',merchantCngn:'2000',debitUsdt:'1.475',expiresAt}}
const calls=celoCheckoutCalls(order,payer,firm,clock),decode=call=>decodeFunctionData({abi:erc20Abi,data:call.data})
assert.deepEqual(calls.map(c=>c.to.toLowerCase()),[POCKET_CELO.assets.USDT.address,POCKET_CELO.assets.USDT.address,reactor,POCKET_CELO.assets.cNGN.address].map(x=>x.toLowerCase()))
assert.deepEqual(decode(calls[0]).args,[reactor,0n]);assert.deepEqual(decode(calls[1]).args,[reactor,1475000n])
assert.equal(calls[2].data,firm.swapData);assert.equal(decode(calls[3]).functionName,'transfer')
assert.deepEqual(decode(calls[3]).args,[recipient,2000000000n]);assert(calls.every(c=>c.value==='0x0'))
let balance='0x1'
const deps={read:async()=>firm,now:()=>clock,rpc:()=>async method=>{
 if(method==='eth_getBalance')return balance
 if(method==='rundler_getUserOperationGasPrice')return {suggested:{maxFeePerGas:'0x10'}}
 if(method==='eth_gasPrice')return '0x20'
 throw Error('Unexpected RPC')
},simulate:async(rpc,address,batch,network)=>{assert.equal(network,42220);assert.equal(address,payer);assert.deepEqual(batch,calls);return {totalGas:100000n}}}
const run=()=>prepareCeloCheckoutGas(order,payer,firm.review.rfqId,deps)
const fee=await run();assert.equal(fee.gasCovered,false);assert.equal(fee.networkFeeCelo,'0.000000000004')
balance='0xffffff';assert.equal((await run()).gasCovered,true)
assert.throws(()=>celoCheckoutCalls({...order,amount:'1000'},payer,firm,clock))
assert.throws(()=>celoCheckoutCalls(order,recipient,firm,clock))
clock+=60001;await assert.rejects(run(),/Refresh/)
console.log('PASS Celo checkout batch order, exact USDT allowance, merchant payout amount, low gas, payer binding and expiry.')
