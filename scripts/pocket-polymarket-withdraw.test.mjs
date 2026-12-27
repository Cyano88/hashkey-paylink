import {test} from 'node:test'
import assert from 'node:assert/strict'
import {encodeEventTopics,erc20Abi,encodeAbiParameters,decodeFunctionData} from 'viem'
import {generatePrivateKey,privateKeyToAccount} from 'viem/accounts'
import {withdrawals,deadlineDetail} from '../api/pocket/polymarket-withdraw.ts'
import {requestValid} from '../api/pocket/polymarket-transfer.ts'
import {base,cash} from '../api/pocket/polymarket-cash.ts'
import {buildDepositWalletBatchRequest} from '@polymarket/builder-relayer-client'
import {getContractConfig} from '@polymarket/builder-relayer-client/dist/config/index.js'
const user='fixture',target='0x'+'4'.repeat(40),amount='2000000'
const signer=privateKeyToAccount(generatePrivateKey())
const a={owner:signer.address,base:'0x'+'1'.repeat(40),market:'0x'+'2'.repeat(40)}
const source='0x'+'a'.repeat(64),destination='0x'+'b'.repeat(64)
function fixture(realPrepare=false){
 const c={time:100000,db:{history:[]},calls:0,addresses:0,nonce:'3',success:false}
 const d=withdrawals({now:()=>c.time,read:async()=>c.db,update:async(_,fn)=>c.db=fn(c.db),
   expiredUnused:async()=>{c.probes=(c.probes||0)+1;return c.unused===true},balance:async()=>amount,approve:async p=>p==='pin',minimum:async()=>2,
   quote:async q=>{assert.equal(q.recipientAddress,a.base);return {quoteId:'q',estToTokenBaseUnit:'1998000'}},
   address:async()=>{c.addresses++;return target},nonce:async()=>c.nonce,
   splitReceipt:async()=>c.match?{bridgeId,exitId,reference,destination}:undefined,
   page:async()=>c.split&&c.success?splitPage:({transactions:c.success?[{fromChainId:'137',fromTokenAddress:cash.token,fromAmountBaseUnit:amount,
     toChainId:'8453',toTokenAddress:base.token,status:'COMPLETED',txHash:destination,createdTimeMs:101000}]:[]}),
   ...(!realPrepare&&{prepare:async body=>async()=>{c.calls++;c.sent=JSON.parse(body);if(c.lost)throw Error();return {transactionID:'id'}}}),
   lookup:async()=>[{state:'STATE_CONFIRMED',transactionID:'id',transactionHash:source}],
   receipt:async(leg,tx,mode)=>{
     const debit=leg==='credit'
     assert.equal(tx,debit?source:destination)
     if(!debit)assert.equal(mode,'observeWithdrawal')
     return {provisional:!debit&&c.behind,time:debit?100000:120000,receipt:{blockNumber:1000n,status:'success',transactionHash:tx,
       logs:[{address:debit?cash.token:base.token,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',
         args:{from:debit?a.market:target,to:debit?target:c.wrong?a.market:a.base}}),
       data:encodeAbiParameters([{type:'uint256'}],[debit?2000000n:1997900n])}]}}
   },linked:async()=>true})
 return {c,d}
}
test('withdrawal: review does not allocate addresses, signature matches official SDK, credit requires exact Base recipient',async()=>{
 const {c,d}=fixture()
 const {id}=await d.review(user,a,amount)
 assert.equal(c.addresses,0)
 await assert.rejects(d.authorize(user,a,id,'bad'))
 assert.equal(c.addresses,0)
 const {typedData}=await d.authorize(user,a,id,'pin')
 const sig=await signer.signTypedData(typedData)
 assert.equal(Number(typedData.message.deadline),Math.floor(c.time/1000)+600)
 const sdk=await buildDepositWalletBatchRequest({signTypedData:(domain,types,message,primaryType)=>signer.signTypedData({domain,types,message,primaryType})},
   {from:a.owner,chainId:137,walletAddress:a.market,nonce:'3',deadline:typedData.message.deadline,calls:typedData.message.calls},getContractConfig(137).DepositWalletContracts)
 const call=sdk.depositWalletParams.calls[0]
 assert.equal(call.target,cash.token)
 assert.deepEqual(decodeFunctionData({abi:erc20Abi,data:call.data}).args,[target,2000000n])
 assert.equal((await d.submit(user,a,id,sig)).state,'submitted')
 assert.deepEqual(c.sent,sdk)
 await assert.rejects(d.submit(user,a,id,sig))
 assert.equal(c.calls,1)
 assert.equal((await d.status(user,a,id)).state,'sent')
 c.time+=4200
 assert.equal((await d.status(user,a,id)).retryAfterMs,2300)
 c.time+=15800;c.success=true;c.wrong=true
 assert.equal((await d.status(user,a,id)).state,'sent')
 c.time+=20000;c.wrong=false
 const done=await d.status(user,a,id)
 assert.equal(done.state,'credited')
 assert.equal(done.creditedUnits,'1997900')
})
test('withdrawal rejects insufficient, wrong account, altered signature, stale nonce or expiry',async()=>{
 const {c,d}=fixture()
 for(const qty of ['1999999','2000001'])await assert.rejects(d.review(user,a,qty))
 const {id}=await d.review(user,a,amount)
 await assert.rejects(d.authorize(user,{...a,base:target},id,'pin'))
 const {typedData}=await d.authorize(user,a,id,'pin')
 await assert.rejects(d.submit(user,a,id,await privateKeyToAccount(generatePrivateKey()).signTypedData(typedData)))
 const sig=await signer.signTypedData(typedData)
 c.nonce='4';await assert.rejects(d.submit(user,a,id,sig))
 c.nonce='3';c.time+=605000;assert.equal((await d.submit(user,a,id,sig)).failure,'deadline')
 assert.equal(c.calls,0)
})
test('ambiguous relay result cannot double-submit',async()=>{
 const {c,d}=fixture()
 c.lost=true
 const {id}=await d.review(user,a,amount)
 const {typedData}=await d.authorize(user,a,id,'pin')
 const sig=await signer.signTypedData(typedData)
 assert.equal((await d.submit(user,a,id,sig)).state,'submitting')
 await assert.rejects(d.submit(user,a,id,sig))
 await assert.rejects(d.review(user,a,amount))
 assert.equal(c.calls,1)
})
test('bridge commands reject injected routes and destinations',()=>{
 const input={action:'review',direction:'withdraw',amount}
 assert.ok(requestValid(input))
 for(const change of [{market:a.market},{to:target},{wallet:a.base},{amount:'-1'},{signature:'x'},{direction:'other'}])
  assert.equal(requestValid({...input,...change}),false)
})

test('a disabled release rejects every value moving action before looking up routes',async()=>{
 const {marketTransfer,permitBridgeRequest}=await import('../api/pocket/polymarket-transfer.ts')
 const previous=process.env.POCKET_POLYMARKET_TRANSFERS
 try{
  delete process.env.POCKET_POLYMARKET_TRANSFERS
  for(const direction of ['fund','withdraw']){
   for(const payload of [{action:'review',amount},{action:'authorize',id:'a'.repeat(36)},{action:'submit',id:'a'.repeat(36),signature:'0x'+'a'.repeat(130)}])
    await assert.rejects(marketTransfer(user,a,{...payload,direction},'session','proof'))
  }
  for(let i=0;i<24;i++)assert.equal(permitBridgeRequest(user,1),true)
  assert.equal(permitBridgeRequest(user,2),false)
  assert.equal(permitBridgeRequest('other',2),true)
  assert.equal(permitBridgeRequest(user,61000),true)
 }finally{if(previous===undefined)delete process.env.POCKET_POLYMARKET_TRANSFERS;else process.env.POCKET_POLYMARKET_TRANSFERS=previous}
})

test('network readiness and receipts use supported finality tags with no latest fallback',async()=>{
 const {marketBlockTag}=await import('../api/pocket/polymarket-finality.ts')
 assert.equal(marketBlockTag(8453),'safe')
 assert.equal(marketBlockTag(137),'finalized')
 assert.throws(()=>marketBlockTag(1))
})

test('lost acknowledgement only unlocks after expiry and finalized proof of unused nonce',async()=>{
 const {c,d}=fixture()
 c.lost=true
 const {id}=await d.review(user,a,amount)
 const {typedData}=await d.authorize(user,a,id,'pin')
 const sig=await signer.signTypedData(typedData)
 await d.submit(user,a,id,sig.slice(0,-2)+(sig.endsWith('1b')?'00':'01'))
 assert.equal(c.sent.signature,sig)
 assert.equal((await d.status(user,a,id)).state,'submitting')
 assert.equal(c.probes,undefined)
 c.time+=605000
 assert.equal((await d.status(user,a,id)).state,'submitting')
 await assert.rejects(d.review(user,a,amount))
 c.unused=true
 await d.pending(user,a)
 assert.equal(c.probes,1)
 c.time+=31000
 assert.equal(await d.pending(user,a),null)
 assert.equal(c.db.current.state,'failed')
 assert.equal(c.db.current.failure,'deadline')
 await assert.rejects(d.submit(user,a,id,sig))
 assert.notEqual((await d.review(user,a,amount)).id,id)
 assert.equal(c.calls,1)
})

test('explicit relayer deadline rejection ends processing, ambiguous timeout stays locked',async t=>{
 for(const name of ['API_KEY','SECRET','PASSPHRASE']){
  const key='POLYMARKET_BUILDER_'+name,old=process.env[key]
  t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
  process.env[key]=Buffer.from('fixture-only').toString('base64')
 }
 let status=400
 t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,'https://relayer-v2.polymarket.com/submit')
  return Response.json({error:'invalid deadline'},{status})
 })
 for(status of [400,504]){
  const {d}=fixture(true)
  const {id}=await d.review(user,a,amount)
  const {typedData}=await d.authorize(user,a,id,'pin')
  const sig=await signer.signTypedData(typedData)
  const result=await d.submit(user,a,id,sig)
  assert.equal(result.state,status===400?'failed':'submitting')
  assert.equal(result.failure,status===400?'deadline_rejected':undefined)
  await assert.rejects(d.submit(user,a,id,sig))
  if(status===400)assert.notEqual((await d.review(user,a,amount)).id,id)
  else await assert.rejects(d.review(user,a,amount))
 }
})

test('deadline diagnostics retain only the normalized constraint',()=>{
 assert.deepEqual(deadlineDetail('deadline must be at least 5 minutes, private data'),{kind:'short',seconds:300})
 assert.deepEqual(deadlineDetail('deadline too far: maximum 3600 seconds'),{kind:'long',seconds:3600})
 assert.deepEqual(deadlineDetail('invalid deadline 1800000000'),{kind:'invalid',seconds:undefined})
})

import {splitCandidate,originReference,matchesPayout,polygonUsdc} from '../api/pocket/polymarket-withdraw-split.ts'
import {intermediate} from '../api/pocket/polymarket-funding-wrap.ts'
import {matchedHistory} from '../api/pocket/polymarket-funding-match.ts'
const route={reverse:true,wallet:a.market,target,market:a.base,amount}
const bridgeId='0x'+'5'.repeat(64),exitId='0x'+'6'.repeat(64),reference='0x'+'7'.repeat(64)
const first={fromChainId:'137',fromTokenAddress:cash.token,fromAmountBaseUnit:amount,toChainId:'137',
 toTokenAddress:polygonUsdc,status:'COMPLETED',txHash:bridgeId,createdTimeMs:107000}
const exit={...first,fromTokenAddress:intermediate,toChainId:'8453',toTokenAddress:base.token,txHash:exitId,createdTimeMs:116000}
const splitPage={transactions:[exit,first],nextCursor:null}
test('split history binds both bridge identifiers without treating them as transaction receipts',()=>{
 assert.deepEqual(splitCandidate(splitPage,route,100000,[]),{bridgeId,exitId,time:116000})
 for(const page of [{transactions:[first]}, {...splitPage,nextCursor:'more'}, {transactions:[first,exit,exit]},
  {transactions:[first,{...exit,status:'PROCESSING'}]}, {transactions:[first,{...exit,fromAmountBaseUnit:'1999999'}]},
  {transactions:[exit,{...first,toChainId:'8453'}]}])
  assert.equal(splitCandidate(page,route,100000,[]),undefined)
 assert.equal(matchedHistory(splitPage,route,[],bridgeId,true),true)
 const past=[{...route,state:'credited',source,destination,bridgeId,exitId,reference}]
 assert.equal(splitCandidate(splitPage,route,100000,past),undefined)
 assert.equal(matchedHistory(splitPage,route,past),true)
 assert.equal(matchedHistory(splitPage,route,past,bridgeId,true),false)
 assert.equal(matchedHistory(splitPage,route,[],destination,true),false)
})
test('equal amounts cannot replace a shared reference and exact recipient',()=>{
 const args=(from,to,units)=>encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint256'}],[from,to,units]).slice(2)
 const call='0xe8017952'+args(target,intermediate,2000000n)+reference.slice(2)
 const payout='0x23b872dd'+args(target,a.base,2000000n)+reference.slice(2)
 assert.equal(originReference(call,route),reference)
 assert.equal(originReference(call,{...route,target:a.base}),undefined)
 assert.equal(originReference(call+call.slice(2),route),undefined)
 assert.equal(matchesPayout(payout,target,a.base,2000000n,reference),true)
 assert.equal(matchesPayout(payout,target,a.base,2000000n,exitId),false)
 assert.equal(matchesPayout(payout,target,a.market,2000000n,reference),false)
 assert.equal(matchesPayout(payout,target,a.base,1999000n,reference),false)
})
test('split withdrawal stays pending until a matching Base receipt and credits only once',async()=>{
 const {c,d}=fixture()
 c.split=true
 const {id}=await d.review(user,a,amount)
 const {typedData}=await d.authorize(user,a,id,'pin')
 await d.submit(user,a,id,await signer.signTypedData(typedData))
 c.success=true
 assert.equal((await d.status(user,a,id)).state,'sent')
 c.time+=20000;c.match=true;c.wrong=true
 assert.equal((await d.status(user,a,id)).state,'sent')
 c.time+=20000;c.wrong=false
 const result=await d.status(user,a,id)
 assert.equal(result.state,'credited')
 assert.equal(result.txHash,destination)
 assert.equal(result.creditedUnits,'1997900')
 assert.equal(c.db.current.bridgeId,bridgeId)
 assert.equal((await d.status(user,a,id)).state,'credited')
 assert.equal(await d.pending(user,a),null)
 assert.equal(c.calls,1)
})

for(const split of [false,true])test('Base delivery is distinct from settlement, split='+split,async()=>{
 const {c,d}=fixture()
 Object.assign(c,{split,match:true,behind:true})
 const {id}=await d.review(user,a,amount)
 const {typedData}=await d.authorize(user,a,id,'pin')
 await d.submit(user,a,id,await signer.signTypedData(typedData))
 c.success=true
 const result=await d.status(user,a,id)
 assert.equal(result.state,'sent')
 assert.deepEqual(result.delivery,{sourceHash:source,txHash:destination,creditedUnits:'1997900',at:120000})
 assert.equal(c.db.current.credited,undefined)
 assert.equal(c.db.current.observed.creditedUnits,'1997900')
 await assert.rejects(d.review(user,a,amount))
 c.time+=20000;c.behind=false
 assert.equal((await d.status(user,a,id)).state,'credited')
 assert.equal(c.db.current.observed,undefined)
 assert.equal(c.calls,1)
})

test('Base receipt observation requires canonical inclusion plus two blocks and never finalizes early',async t=>{
 const {confirmedReceipt}=await import('../api/pocket/polymarket-funding-proof.ts')
 const saved=process.env.PRIVATE_RPC_URL
 t.after(()=>{if(saved===undefined)delete process.env.PRIVATE_RPC_URL;else process.env.PRIVATE_RPC_URL=saved})
 process.env.PRIVATE_RPC_URL='https://withdrawal.test.invalid'
 let latest=1001,safe=990,canonical=true
 const blockHash='0x'+'4'.repeat(64)
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.match(String(url),/^https:\/\/withdrawal\.test\.invalid/)
  const req=JSON.parse(opts.body)
  const hex=n=>'0x'+n.toString(16)
  const result={
   eth_chainId:'0x2105',
   eth_getTransactionReceipt:{transactionHash:destination,blockNumber:hex(1000),blockHash,status:'0x1',logs:[]},
   eth_getBlockByNumber:req.params?.[0]==='safe'?{number:hex(safe)}:{number:hex(1000),hash:canonical?blockHash:source,timestamp:'0x78'},
   eth_blockNumber:hex(latest)
  }[req.method]
  assert.ok(result)
  return Response.json({jsonrpc:'2.0',id:req.id,result})
 })
 const read=()=>confirmedReceipt('source',destination,'observeWithdrawal')
 assert.equal(await read(),undefined)
 latest++
 assert.equal(await confirmedReceipt('source',destination),undefined)
 assert.equal((await read()).provisional,true)
 canonical=false
 assert.equal(await read(),undefined)
 canonical=true;safe=1000
 assert.equal((await read()).provisional,false)
})
