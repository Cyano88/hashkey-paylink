import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeFunctionData,parseAbi,erc20Abi,zeroAddress,encodeAbiParameters,encodeEventTopics} from 'viem'
import {entryPoint07Address} from 'viem/account-abstraction'
import {sentActivity,withdrawalPlan,withdrawalData,delivered,stockWithdrawalsEnabled} from '../../api/pocket/base-stock-withdrawal.js'
const sender='0x1111111111111111111111111111111111111111'
const address='0x2222222222222222222222222222222222222222'
const draft={symbol:'NVDAc',shareUnits:'711945',address,max:true}
const scale=10n**18n
const feeRecipient='0xbf36A13d26DF07dbb7A9a1eed1b5a575D4AdA822' as const
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const plan={...withdrawalPlan(draft,sender,'wallet',711945n,scale),feeRecipient,fee:'2000'}
const free={...plan,pocketId:'lola',feeRecipient:undefined,fee:'0'}
test('sponsorship is mandatory',()=>{
 delete process.env.POCKET_BASE_STOCK_SPONSORSHIP_VERIFIED
 process.env.POCKET_BASE_STOCK_WITHDRAWALS='true'
 assert.equal(stockWithdrawalsEnabled(),false)
})
test('Max sends full shares and only USDC gas reimbursement, Pocket ID is free',()=>{
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
 const [calls]=decodeFunctionData({abi,data:withdrawalData(plan)}).args
 assert.equal(calls.length,2)
 assert.equal(calls[1].target.toLowerCase(),usdc)
 assert.equal(calls[1].value,0n)
 const gas=decodeFunctionData({abi:erc20Abi,data:calls[1].data})
 assert.equal(gas.functionName,'transfer')
 assert.deepEqual(gas.args,[feeRecipient,2000n])
 assert.deepEqual(decodeFunctionData({abi,data:withdrawalData(free)}).args[0],[calls[0]])
 assert.throws(()=>withdrawalData({...plan,feeRecipient:'0xcE5dF9e1115F81a2Fc2F65941B20B820d508e753'}))
 assert.throws(()=>withdrawalData({...plan,fee:'0'}))
 assert.equal(calls[0].target.toLowerCase(),plan.asset)
 assert.equal(calls[0].value,0n)
 const decoded=decodeFunctionData({abi:erc20Abi,data:calls[0].data})
 assert.equal(decoded.functionName,'transfer')
 assert.deepEqual(decoded.args,[address,711945n])
})
test('share conversion, stale Max, nonrepresentable units and invalid recipients',()=>{
 const partial={...draft,max:false,shareUnits:'100',pocketId:'lola'}
 assert.equal(withdrawalPlan(partial,sender,'wallet',100n,2n*scale).raw,'50')
 assert.throws(()=>withdrawalPlan({...partial,shareUnits:'101'},sender,'wallet',100n,2n*scale))
 for(const balance of [0n,711944n,711946n])assert.throws(()=>withdrawalPlan(draft,sender,'wallet',balance,scale))
 for(const address of [zeroAddress,sender,plan.asset,'bad'])assert.throws(()=>withdrawalPlan({...draft,address},sender,'wallet',711945n,scale))
 for(const symbol of ['USDC','__proto__','constructor'])assert.throws(()=>withdrawalPlan({...draft,symbol},sender,'wallet',711945n,scale))
})
test('settlement requires the correct successful operation and exactly the approved debits',()=>{
 const abi=parseAbi(['event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)'])
 const hash=('0x'+'a'.repeat(64)) as `0x${string}`
 const common={removed:false,transactionHash:hash,blockHash:hash}
 const op={...common,address:entryPoint07Address,topics:encodeEventTopics({abi,eventName:'UserOperationEvent',args:{userOpHash:hash,sender,paymaster:address}}),
  data:encodeAbiParameters([{type:'uint256'},{type:'bool'},{type:'uint256'},{type:'uint256'}],[1n,true,1n,1n])}
 const sent={...common,address:plan.asset,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',args:{from:sender,to:address}}),data:encodeAbiParameters([{type:'uint256'}],[711945n])}
 const ok=(...logs:any[])=>delivered({...common,status:'success',to:entryPoint07Address,logs} as any,plan)
 const gas={...sent,address:usdc,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',args:{from:sender,to:feeRecipient}}),data:encodeAbiParameters([{type:'uint256'}],[2000n])}
 assert.ok(ok(sent,gas,op))
 assert.ok(!ok(sent,op)&&!ok(sent,gas,gas,op)&&!ok(sent,gas,sent,op))
 assert.ok(!ok(sent,{...gas,topics:sent.topics},op)&&!ok(sent,{...gas,data:sent.data},op))
 const freeOk=(...logs:any[])=>delivered({...common,status:'success',to:entryPoint07Address,logs} as any,free)
 assert.ok(freeOk(sent,op)&&!freeOk(sent,gas,op))
 assert.ok(!ok(sent)&&!ok(op)&&!ok(sent,sent,op)&&!ok({...sent,address:sender},op)&&!ok({...sent,removed:true},op))
 assert.ok(!ok({...sent,data:encodeAbiParameters([{type:'uint256'}],[711944n])},op))
})

test('only verified sends from the linked wallet enter history, including legacy and archived transfers',()=>{
 const sent={...draft,asset:'0xb20000000000000000000078ee7ce2fe4908108c',sender,walletId:'w',owner:'me',stage:'sent',hash:'0x'+'a'.repeat(64),expires:1760000120000,fee:'3567',shareUnits:'355972',challenge:'private',id:'id',raw:'355972',ratio:'1'} as const
 const history=(r:any)=>sentActivity(r,'me',sender,'w')
 const result=history({...sent,previous:[sent],archive:[sent]})
 assert.deepEqual(result,[{symbol:'NVDAc',sender,direction:'out',quantity:'0.00355972',shares:'0.00355972',fee:'0.003567',at:1760000000000,reviewTimeOnly:true,txHash:sent.hash,address,pocketId:undefined}])
 for(const change of [{owner:'other'},{sender:address},{walletId:'old'},{stage:'approval'},{stage:'failed'},{asset:address}])assert.deepEqual(history({...sent,...change}),[])
 assert.equal(history({...sent,stage:'review',archive:[{...sent,sentAt:1760000001000}]})[0].at,1760000001000)
})
