import assert from 'node:assert/strict'
import {decodeFunctionData,encodeEventTopics,encodeAbiParameters,parseAbi} from 'viem'
import {quoteNativeSend,sealNativeSend,openNativeSend,confirmsNativeSend} from '../api/pocket/native-send-quote.ts'
import {POCKET_EURC} from '../src/pocket/lib/pocketEurc.ts'
import {createNativeSendHandler} from '../api/pocket/native-send.ts'
process.env.POCKET_SWAP_QUOTE_SECRET='eurc-test-only-secret-at-least-32-characters'
const binding={ownerId:'owner',walletId:'wallet',network:'base',asset:'EURC',walletAddress:'0x1111111111111111111111111111111111111111',recipient:'0x2222222222222222222222222222222222222222',amount:'1.123456'}
const q=await quoteNativeSend(binding,async()=> '0.000001')
assert.equal(q.amountUnits,'1123456');assert.equal(q.totalUnits,q.amountUnits)
assert.equal(q.feeUnits,'1500000000000')
const token=sealNativeSend(q);assert.deepEqual(openNativeSend(token,'owner'),q)
assert.throws(()=>openNativeSend(token,'other'))
await assert.rejects(()=>quoteNativeSend({...binding,network:'arbitrum'},async()=> '0.000001'))
await assert.rejects(()=>quoteNativeSend({...binding,amount:'1.1234567'},async()=> '0.000001'))
const batchAbi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const calls=decodeFunctionData({abi:batchAbi,data:q.callData}).args[0]
assert.equal(q.feeRoutingVersion,2)
assert.equal(calls[1].target.toLowerCase(),(await import('../src/lib/platformFees.ts')).EVM_GAS_REIMBURSEMENT.toLowerCase())
const log={address:POCKET_EURC.base.address,topics:encodeEventTopics({abi:parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)']),eventName:'Transfer',args:{from:q.walletAddress,to:q.recipient}}),data:encodeAbiParameters([{type:'uint256'}],[1123456n])}
const trace={type:'CALL',to:q.walletAddress,input:q.callData,calls:calls.map(c=>({type:'CALL',from:q.walletAddress,to:c.target,value:'0x'+c.value.toString(16),input:c.data,logs:c.target.toLowerCase()===POCKET_EURC.base.address.toLowerCase()?[log]:[]}))}
assert.equal(confirmsNativeSend(q,trace),true)
const missing=structuredClone(trace);missing.calls[0].logs=[];assert.equal(confirmsNativeSend(q,missing),false)
const wrong=structuredClone(trace);wrong.calls[0].logs[0].address='0x3333333333333333333333333333333333333333';assert.equal(confirmsNativeSend(q,wrong),false)
const reverted=structuredClone(trace);reverted.calls[0].error='reverted';assert.equal(confirmsNativeSend(q,reverted),false)
console.log('PASS EURC send precision, separate ETH fee, ownership, network restrictions and exact onchain evidence')
let gas=0n,eurc=2000000n,writes=0
const handler=createNativeSendHandler({identity:async()=>({userId:'owner'}),enabled:()=>true,readLink:async()=>({privyUserId:'owner',chain:'base',purpose:'payment',circleWalletId:'wallet',circleWalletAddress:binding.walletAddress,circleBlockchain:'BASE'}),estimate:async()=> '0.000001',approval:async()=>true,find:async()=>null,challenge:async()=>{writes++;throw Error('Unexpected broadcast')},rpc:async(_network,method)=>method==='eth_chainId'?'0x2105':method==='eth_getBalance'?'0x'+gas.toString(16):method==='eth_call'?'0x'+eurc.toString(16):null})
async function call(body){const res={statusCode:200,setHeader(){},status(n){this.statusCode=n;return this},json(body){this.body=body;return this}};await handler({method:'POST',headers:{},body},res);return res}
let response=await call({action:'quote',network:'base',asset:'EURC',recipient:binding.recipient,amount:'1'})
assert.equal(response.body.sufficientBalance,false);assert.equal(response.body.balanceError,'Insufficient ETH for the network fee.')
const denied=await call({action:'execute',quoteToken:response.body.quoteToken})
assert.equal(denied.statusCode,409);assert.equal(denied.body.error,'Insufficient ETH for the network fee.');assert.equal(writes,0)
gas=10n**18n;eurc=0n
response=await call({action:'quote',network:'base',asset:'EURC',recipient:binding.recipient,amount:'1'})
assert.equal(response.body.balanceError,'Insufficient EURC.')
eurc=2000000n
response=await call({action:'quote',network:'base',asset:'EURC',recipient:binding.recipient,amount:'1'})
assert.equal(response.body.sufficientBalance,true);assert.equal(response.body.balanceError,null)
console.log('PASS EURC API distinguishes token shortage from ETH fee shortage and never broadcasts either')

assert.equal((await call({action:'quote',asset:'USDC',network:'base',amount:'1',recipient:binding.recipient})).statusCode,400)
assert.equal((await call({action:'quote',asset:'ETH',network:'ethereum',amount:'1',recipient:binding.recipient})).statusCode,409)
assert.equal(writes,0)
