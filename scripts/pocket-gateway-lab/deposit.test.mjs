import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeFunctionData,parseAbi} from 'viem'
import {directDepositReview} from '../../api/pocket/gateway-deposit.ts'
import {gatewayReviewHandler} from '../../api/pocket/gateway-review.ts'
import {evmGasRecipient} from '../../src/lib/platformFees.ts'
const wallet='0x'+'1'.repeat(40)
const link={privyUserId:'me',chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletAddress:wallet,circleWalletId:'id'}
const read=async key=>{assert.equal(key,'me:base');return link}
const deps={read,available:async()=>1000000n,rate:async()=>200000000000n,now:()=>10,simulate:async()=>'0.000001'}
const review=(over={},amount='500000')=>directDepositReview('me',amount,'test-token',{...deps,...over})
test('Arc verifies the wallet once per review and simulates each distinct batch',async()=>{
 let checks=0
 const calls=[]
 const arc={...deps,simulate:undefined,read:async()=>({...link,chain:'arc',circleBlockchain:'ARC'}),
  estimator:async p=>{assert.equal(p.walletId,'id');assert.equal(p.chain,'arc');checks++
   return async data=>{calls.push(data);return '0.000123'}}}
 for(const fixed of [false,true]){
  const result=await directDepositReview('me','500000','test-token',arc,'arc',fixed)
  assert.equal(result.fee,'123')
  assert.equal(result.debit,fixed?'500000':'500123')
 }
 assert.equal(checks,2)
 assert.equal(calls.length,4)
 assert.notEqual(calls[0],calls[1])
})
test('exact Base deposit amount, allowance reset and gas-only recovery',async()=>{
 const calls=[]
 const result=await review({simulate:async input=>{calls.push(input);return '0.000001'}})
 assert.deepEqual(result,{ok:true,reviewOnly:true,route:'base-direct',credit:'500000',debit:'502000',fee:'2000',validMs:30000})
 assert.equal(calls.length,2)
 const {walletId,walletAddress,callData}=calls[1]
 assert.equal(walletId,'id');assert.equal(walletAddress,wallet)
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function deposit(address,uint256)','function transfer(address,uint256)'])
 const rows=decodeFunctionData({abi,data:callData}).args[0]
 const g='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee',u='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
 assert.deepEqual(rows.map(c=>{
  const r=decodeFunctionData({abi,data:c.data})
  return [c.target.toLowerCase(),c.value,r.functionName,r.args[0].toLowerCase(),r.args[1]]
 }),[[u,0n,'approve',g,0n],[u,0n,'approve',g,500000n],[g,0n,'deposit',u,500000n],[u,0n,'approve',g,0n],
 [u,0n,'transfer',evmGasRecipient({feeRoutingVersion:2}).toLowerCase(),2000n]])
})
test('reject fee overruns, insufficient funds, stale quotes and mismatched accounts',async()=>{
 assert.equal((await review({},'999999')).code,'insufficient')
 assert.equal((await review({available:async()=>20000000n},'12500000')).debit,'12502000')
 assert.equal((await review({available:async()=>501999n})).code,'insufficient')
 let time=0
 await assert.rejects(review({now:()=>time,simulate:async()=>{time=30000;return '0.0001'}}))
 for(const patch of [{privyUserId:'other'},{chain:'arc'},{purpose:'agent'}])await assert.rejects(review({read:async()=>({...link,...patch})}))
 for(const amount of ['0','1e5','9007199254740992','-1'])await assert.rejects(review({},amount))
})
test('each authenticated owner is scoped to their own requests and recovery gates new payments',async()=>{
 let owner='u1',ready=true
 const handler=gatewayReviewHandler({identity:async()=>({userId:owner}),ready:()=>ready,canDeposit:async()=>true,
  deposit:async verified=>({state:verified}),send:async verified=>({state:verified})})
 const run=async action=>{let out;await handler({method:'POST',body:{action,owner:'forged'}},{status(){return this},setHeader(){},json(x){out=x}});return out}
 assert.equal((await run('send-review')).state,'u1')
 owner='u2';assert.equal((await run('deposit-review')).state,'u2')
 ready=false
 for(const a of ['deposit-confirm','send-confirm','send-review','deposit-review'])assert.equal((await run(a)).code,'unavailable')
 assert.equal((await run('send-status')).state,'u2')
 owner='';assert.equal((await run('send-balance')).code,'auth')
})

test('Arc review charges gas in USDC and never queries the ETH rate',async()=>{
 const simulate=async input=>{assert.equal(input.chain,'arc');assert.equal(input.walletAddress,wallet);return '0.000123'}
 const arc={...deps,simulate,read:async key=>{assert.equal(key,'me:arc-mainnet');return {...link,chain:'arc',circleBlockchain:'ARC'}},rate:async()=>{throw Error('ETH rate called')}}
 const result=await directDepositReview('me','500000','test-token',arc,'arc')
 assert.deepEqual(result,{ok:true,reviewOnly:true,route:'arc-direct',credit:'500000',debit:'500123',fee:'123',validMs:30000})
 assert.equal((await directDepositReview('me','999999','test-token',arc,'arc')).code,'insufficient')
})

test('pausing Arc hides new routes and leaves status checks and Base available',async()=>{
 const previous=process.env.POCKET_GATEWAY_ARC_DEPOSIT
 try{
  delete process.env.POCKET_GATEWAY_ARC_DEPOSIT
  const handler=gatewayReviewHandler({identity:async()=>({userId:'me'}),ready:()=>true,canDeposit:async()=>true,
   deposit:async()=>({state:'checking'}),send:async()=>({state:'ready',arcAvailable:true})})
  const run=async(action,sourceChain='arc')=>{let out;await handler({method:'POST',body:{action,sourceChain}},{status(){return this},setHeader(){},json(x){out=x}});return out}
  for(const a of ['arc-deposit-review','arc-deposit-confirm','send-review','send-confirm','send-max'])assert.equal((await run(a)).code,'unavailable')
  assert.equal((await run('send-balance','base')).arcAvailable,false)
  assert.equal((await run('send-status')).state,'ready')
  assert.equal((await run('arc-deposit-status')).state,'checking')
  process.env.POCKET_GATEWAY_ARC_DEPOSIT='true'
  assert.equal((await run('send-balance','base')).arcAvailable,true)
  assert.equal((await run('arc-deposit-review')).state,'checking')
 }finally{if(previous===undefined)delete process.env.POCKET_GATEWAY_ARC_DEPOSIT;else process.env.POCKET_GATEWAY_ARC_DEPOSIT=previous}
})

test('Arc fixed debit stays within budget when the simulation moves by a few units',async()=>{
 let calls=0
 const arc={...deps,read:async()=>({...link,chain:'arc',circleBlockchain:'ARC'}),simulate:async()=>++calls%2?'0.00201':'0.002'}
 const q=await directDepositReview('me','1000000','test',arc,'arc',true)
 assert.equal(calls,2)
 assert.equal(q.debit,'1000000')
 assert.equal(q.credit,'997990')
 assert.equal(q.fee,'2010')
})
test('Arc fixed debit absorbs changing gas without overdrawing the delivery',async()=>{
 let calls=0
 const arc={...deps,read:async()=>({...link,chain:'arc',circleBlockchain:'ARC'}),simulate:async()=>++calls===1?'0.002':'0.0021'}
 const fixed=(units)=>directDepositReview('me',units,'test',arc,'arc',true)
 const q=await fixed('1000000')
 assert.equal(calls,3)
 assert.equal(q.debit,'1000000');assert.equal(q.fee,'2100');assert.equal(q.credit,'997900')
 assert.equal((await fixed('1000001')).code,'insufficient')
 assert.equal((await fixed('1')).code,'insufficient')
 await assert.rejects(directDepositReview('me','1000000','test',deps,'base',true))
})
