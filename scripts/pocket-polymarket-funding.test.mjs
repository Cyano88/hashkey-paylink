import {test} from 'node:test'
import assert from 'node:assert/strict'
import {encodeEventTopics,erc20Abi,encodeAbiParameters,decodeFunctionData,parseAbi} from 'viem'
import {createFunding} from '../api/pocket/polymarket-funding.ts'
import {base,cash} from '../api/pocket/polymarket-cash.ts'
const wallet='0x'+'1'.repeat(40),market='0x'+'2'.repeat(40),target='0x'+'3'.repeat(40)
const source='0x'+'a'.repeat(64),destination='0x'+'b'.repeat(64)
const row={fromChainId:'8453',toChainId:'137',fromTokenAddress:base.token,toTokenAddress:cash.token,
  fromAmountBaseUnit:'2000000',createdTimeMs:101000,status:'COMPLETED',txHash:destination}
function receipt(leg,amount){
 const debit=leg==='source'
 return {time:debit?100000:120000,receipt:{blockNumber:1000n,status:'success',transactionHash:debit?source:destination,
  logs:[{address:debit?base.token:cash.token,topics:encodeEventTopics({abi:erc20Abi,eventName:'Transfer',
  args:{from:debit?wallet:target,to:debit?target:market}}),
  data:encodeAbiParameters([{type:'uint256'}],[amount??(debit?2000000n:1997555n)])}]}}
}
function setup(opts={}){
 const ctx={now:100000,store:undefined,issues:[],pages:0}
 const d={now:()=>ctx.now,link:async()=>({privyUserId:'u',circleWalletAddress:wallet,circleWalletId:'wallet',
  chain:'base',purpose:'payment',circleBlockchain:'BASE'}),read:async()=>ctx.store,
  update:async(_,fn)=>ctx.store=fn(ctx.store??{history:[]}),baseMinimum:async()=>2,balance:async()=>3000000n,
  marketOwner:async()=>wallet,deriveMarketWallet:async()=>market,destination:async()=>({target,market}),
  quote:async()=>({quoteId:'q',estToTokenBaseUnit:'1999000'}),approve:async t=>t==='approved',
  create:async p=>{await p.beforeIssue();ctx.issues.push(p);return {challengeId:'challenge'}},
  inspect:async()=>({status:'pending',txHash:source}),recover:async()=>null,
  page:async a=>{assert.equal(a,target);ctx.pages++;return {transactions:[row]}},receipt:async leg=>receipt(leg),...opts}
 const page=d.page
 const service=createFunding({...d,page:async a=>ctx.store?.current?.state==='sent'?page(a):{transactions:[]},linked:opts.linked??(async()=>false)})
 return {ctx,service,prepare:()=>service.prepare('u','2000000'),
   confirm:id=>service.confirm('u',id,'circle-session','approved'),status:()=>service.status('u','circle-session')}
}
test('only one exact Base USDC transfer for concurrent confirmations, no secrets stored',async()=>{
 const {ctx,prepare,confirm}=setup()
 const {id}=await prepare()
 await Promise.allSettled([confirm(id),confirm(id)])
 assert.equal(ctx.issues.length,1)
 const p=ctx.issues[0]
 assert.equal(p.idempotencyKey,id)
 assert.equal(p.walletAddress,wallet)
 const {args:[calls]}=decodeFunctionData({abi:parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)']),data:p.callData})
 assert.equal(calls.length,1)
 assert.equal(calls[0].target.toLowerCase(),base.token.toLowerCase())
 assert.equal(calls[0].value,0n)
 const transfer=decodeFunctionData({abi:erc20Abi,data:calls[0].data})
 assert.equal(transfer.functionName,'transfer')
 assert.deepEqual(transfer.args,[target,2000000n])
 assert.equal(JSON.stringify(ctx.store).includes('circle-session'),false)
 assert.equal((await prepare()).id,id)
})
test('insufficient, below minimum, expired and unsigned reviews cannot issue',async()=>{
 const {service,ctx,prepare,confirm}=setup()
 for(const n of ['1000000','3000001','1.4'])await assert.rejects(service.prepare('u',n))
 const {id}=await prepare()
 await assert.rejects(service.confirm('u',id,'session','invalid'))
 ctx.now+=31000
 await assert.rejects(confirm(id))
 assert.equal(ctx.issues.length,0)
})
test('dismissal reopens only the same pending Circle request with fresh approval',async()=>{
 const a=setup({inspect:async p=>{
   assert.equal(p.depositRef,'pocket:poly-fund:'+a.ctx.store.current.id)
   return {status:'awaiting_approval'}
 },quote:async()=>({quoteId:'q',estToTokenBaseUnit:'1999000',estFeeBreakdown:{appFeeUsd:0,fillCostUsd:0,gasUsd:0.001,minReceived:1.95}})})
 const {id}=await a.prepare()
 await a.confirm(id)
 const retry=(token,expiry)=>a.service.revisit('u',id,'circle-session',token,expiry)
 assert.equal((await a.status()).awaitingApproval,true)
 a.ctx.now+=31000
 const quote=await retry()
 assert.equal(quote.state,'review')
 assert.equal(quote.challengeId,undefined)
 await assert.rejects(retry('approved','1'))
 await assert.rejects(retry('invalid',String(quote.expires)))
 assert.equal((await retry('approved',String(quote.expires))).challengeId,'challenge')
 assert.equal(a.ctx.issues.length,1)
})
test('ambiguous or submitted approvals cannot be reissued, terminal non-submission releases the old review',async()=>{
 for(const state of [{status:'pending'},{status:'pending',txHash:source},{status:'failed',notSubmitted:true,approvalOutcome:'cancelled'}]){
  const a=setup({inspect:async()=>state})
  const {id}=await a.prepare()
  await a.confirm(id)
  const next=await a.service.revisit('u',id,'circle-session')
  assert.equal(next.challengeId,undefined)
  assert.equal(next.state,state.notSubmitted?'cancelled':'approval')
  assert.equal((await a.prepare()).id===id,!state.notSubmitted)
  assert.equal(a.ctx.issues.length,1)
 }
})
test('only explicit unsigned cancellation permits a fresh review',async()=>{
 const a=setup({inspect:async()=>({status:'failed',notSubmitted:true,approvalOutcome:'cancelled'})})
 const {id}=await a.prepare()
 await a.confirm(id)
 assert.equal((await a.status()).state,'cancelled')
 assert.notEqual((await a.prepare()).id,id)
})
test('timeout after dispatch remains recoverable without another debit',async()=>{
 let calls=0
 const a=setup({create:async p=>{await p.beforeIssue();calls++;throw Error('timeout')},
  recover:async()=> 'recovered',inspect:async()=>({status:'awaiting_approval'})})
 const {id}=await a.prepare()
 assert.equal((await a.confirm(id)).state,'issuing')
 assert.equal((await a.confirm(id)).state,'issuing')
 assert.equal((await a.status()).challengeId,'recovered')
 assert.equal(calls,1)
})
test('require exact source and credit, reject wrong token, ambiguous deposits, old hashes and missing linkage',async()=>{
 for(const opts of [{},{receipt:async leg=>receipt(leg,3n),linked:async()=>true},
  ...[[row,row],[{...row,createdTimeMs:99000}],[{...row,toTokenAddress:base.token}],[{...row,status:'FAILED'}]].map(transactions=>({page:async()=>({transactions}),linked:async()=>true}))]){
  const a=setup(opts)
  await a.confirm((await a.prepare()).id)
  assert.notEqual((await a.status()).state,'credited')
 }
})
test('simulated verified pair shows actual credit exactly once, never quoted output',async()=>{
 const a=setup({linked:async(route,e)=>e.source===source&&e.block===1000n&&route.market===market})
 await a.confirm((await a.prepare()).id)
 const status=await a.status()
 assert.equal(status.state,'credited')
 assert.equal(status.creditedUnits,'1997555')
 assert.deepEqual(await a.status(),status)
 assert.equal(a.ctx.pages,1)
})

import {matchedHistory,uniqueSource} from '../api/pocket/polymarket-funding-match.ts'
const route={wallet,target,market,amount:'2000000'}
const older='0x'+'c'.repeat(64),priorHash='0x'+'d'.repeat(64)
const prior={...route,state:'credited',source:older,destination:priorHash}
const event={from:wallet,hash:source,block:1000n,amount:2000000n}
const evidence={block:1000n,source,time:100000,destinationTime:120000}
test('two identical amounts require independent, already reconciled history',()=>{
 const page={transactions:[row,{...row,txHash:priorHash,createdTimeMs:90000}]}
 const events=[event,{...event,hash:older,block:900n}]
 assert.equal(matchedHistory(page,route,[],destination),false)
 assert.equal(uniqueSource(route,evidence,[],events),false)
 assert.equal(matchedHistory(page,route,[prior],destination),true)
 assert.equal(uniqueSource(route,evidence,[prior],events),true)
 assert.equal(uniqueSource(route,evidence,[prior],[...events,{...event,from:target,hash:priorHash}]),false)
})
test('reject truncated history, duplicate rows, wrong sender, replay and missing source',()=>{
 for(const page of [{transactions:[row],nextCursor:'more'},{transactions:[row,row]},{transactions:[row,{...row,status:'PROCESSING'}]},{transactions:[row,null]},{}])
   assert.equal(matchedHistory(page,route,[],destination),false)
 assert.equal(matchedHistory({transactions:[row]},route,[{...prior,destination}],destination),false)
 for(const events of [[],[event,event],[{...event,from:market}],[{...event,block:999n}],[{...event,amount:1n}]])
   assert.equal(uniqueSource(route,evidence,[],events),false)
})
test('concurrent external deposit cannot reuse a prior transaction or count as our credit',async()=>{
 const a=setup({linked:async(r,e,h)=>uniqueSource(r,e,h,[event,{...event,hash:older,from:target}])})
 await a.confirm((await a.prepare()).id)
 const status=await a.status()
 assert.equal(status.state,'sent')
 assert.equal(status.creditedUnits,undefined)
 assert.equal((await a.status()).state,'sent')
 assert.equal(a.ctx.pages,1)
 assert.equal(a.ctx.issues.length,1)
})

test('actual viem request limits by USDC token, recipient and block, fails closed on rejected RPC',async t=>{
 const {reconcileSource}=await import('../api/pocket/polymarket-funding-match.ts')
 const saved=process.env.PRIVATE_RPC_URL
 t.after(()=>{if(saved===undefined)delete process.env.PRIVATE_RPC_URL;else process.env.PRIVATE_RPC_URL=saved})
 process.env.PRIVATE_RPC_URL='https://only.test.invalid'
 let calls=0,fail=false,behind=false
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.ok(String(url).startsWith('https://only.test.invalid'))
  const body=JSON.parse(opts.body)
  const result=req=>{
   let result
   if(req.method==='eth_chainId')result='0x2105'
   else if(req.method==='eth_getBlockByNumber'){
    assert.ok(req.params[0]==='safe'||(behind&&req.params[0]==='latest'))
    result=behind&&req.params[0]==='safe'?{number:'0x300',timestamp:'0x50'}:{number:'0x410',timestamp:'0x90'}
   }else{
    assert.equal(req.method,'eth_getLogs')
    const q=req.params[0]
    assert.equal(q.fromBlock,'0x2bc')
    assert.equal(q.toBlock,'0x410')
    assert.equal(q.address.toLowerCase(),base.token.toLowerCase())
    assert.equal(q.topics[1],null)
    assert.equal(q.topics[2].slice(-40),target.slice(2))
    calls++
    if(fail)return {id:req.id,jsonrpc:'2.0',error:{code:-32005,message:'limit exceeded'}}
    result=[{...receipt('source').receipt.logs[0],transactionHash:source,blockNumber:'0x3e8',logIndex:'0x3',removed:false}]
   }
   return {jsonrpc:'2.0',id:req.id,result}
  }
  return Response.json(Array.isArray(body)?body.map(result):result(body))
 })
 assert.equal(await reconcileSource(route,evidence,[]),true)
 assert.equal(calls,1)
 fail=true
 assert.equal(await reconcileSource(route,evidence,[]),false)
 assert.equal(calls,2)
 const {fundingMatch}=await import('../api/pocket/polymarket-funding-match.ts')
 behind=true;fail=false
 assert.equal(await reconcileSource(route,evidence,[]),false)
 assert.equal(await fundingMatch(route,evidence,[]),'received')
 fail=true
 assert.equal(await fundingMatch(route,evidence,[]),false)
})

test('finalized pUSD is shown before Base settlement, without releasing the journal lock',async()=>{
 let safe=false
 const a=setup({linked:async()=>safe?true:'received'})
 await a.confirm((await a.prepare()).id)
 const first=await a.status()
 assert.equal(first.state,'sent')
 assert.deepEqual(first.delivery,{creditedUnits:'1997555',at:120000,sourceHash:source,txHash:destination})
 assert.equal(a.ctx.store.current.credited,undefined)
 assert.equal(a.ctx.store.current.state,'sent')
 assert.equal((await a.prepare()).id,first.id)
 safe=true;a.ctx.now+=16000
 assert.equal((await a.status()).state,'credited')
 assert.equal(a.ctx.issues.length,1)
})
test('missing destination proof or ambiguous history never shows delivery',async()=>{
 for(const invalid of [{receipt:async leg=>leg==='source'?receipt(leg):undefined},{page:async()=>({transactions:[row,row]})}]){
  const a=setup({...invalid,linked:async()=>'received'})
  await a.confirm((await a.prepare()).id)
  const result=await a.status()
  assert.equal(result.state,'sent')
  assert.equal(result.delivery,undefined)
 }
})
test('observed credit retries matching after 15 seconds without creating a second debit',async()=>{
 let checks=0
 const a=setup({linked:async()=>++checks===2})
 await a.confirm((await a.prepare()).id)
 assert.equal((await a.status()).state,'sent')
 assert.equal(a.ctx.store.current.observedCredit,destination)
 a.ctx.now+=14999
 const waiting=await a.status()
 assert.equal(waiting.state,'sent')
 assert.equal(waiting.retryAfterMs,1)
 assert.equal(checks,1)
 a.ctx.now++
 assert.equal((await a.status()).state,'credited')
 assert.equal(a.ctx.issues.length,1)
})
test('safe credit refreshes wallet before receipt matching finishes, without new authorization',async()=>{
 let finish
 const blocked=new Promise(resolve=>{finish=resolve})
 const a=setup({linked:async()=>blocked})
 await a.confirm((await a.prepare()).id)
 // Circle status has already verified the source and persisted it.
 Object.assign(a.ctx.store.current,{state:'sent',source,sourceBlock:'1000',sourceTime:100000})
 const progress=await a.service.progress('u',market)
 assert.deepEqual(progress,{pending:true,refresh:true})
 assert.equal(a.ctx.store.current.state,'sent')
 assert.equal(a.ctx.store.current.credited,undefined)
 assert.equal(a.ctx.issues.length,1)
 finish(true)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(a.ctx.store.current.state,'credited')
 assert.equal(a.ctx.store.current.credited,'1997555')
})
test('progress never requests Circle or handles a different wallet, respects backoff',async()=>{
 const a=setup({inspect:async()=>{throw Error('unexpected')},page:async()=>{a.ctx.pages++;throw Error('offline')}})
 await a.confirm((await a.prepare()).id)
 assert.deepEqual(await a.service.progress('u',market),{pending:false})
 Object.assign(a.ctx.store.current,{state:'sent',source,sourceBlock:'1000',sourceTime:100000})
 assert.deepEqual(await a.service.progress('u',target),{pending:false})
 await Promise.all([a.service.progress('u',market),a.service.progress('u',market)])
 assert.equal(a.ctx.pages,1)
 assert.equal(a.ctx.issues.length,1)
 assert.equal(a.ctx.store.current.state,'sent')
 await a.service.progress('u',market)
 assert.equal(a.ctx.pages,1)
})
test('progress endpoint binds identity and permits only read operations',async()=>{
 const {createProgressHandler}=await import('../api/pocket/polymarket-progress.ts')
 let calls=0
 const run=createProgressHandler({enabled:()=>true,identity:async()=> 'u',marketOwner:async()=>wallet,
  deriveMarketWallet:async()=>market,progress:async(id,m)=>{assert.equal(id,'u');assert.equal(m,market);calls++;return {pending:false}}})
 const req={method:'GET',query:{}},res={setHeader(){},sendStatus:n=>n,json:x=>x}
 assert.equal(await run({...req,query:{wallet:target}},res),400)
 assert.equal(await run({...req,method:'POST'},res),405)
 assert.deepEqual(await run(req,res),{ok:true,pending:false})
 assert.equal(calls,1)
})

import {wrapCandidate,verifiedWrap,intermediate} from '../api/pocket/polymarket-funding-wrap.ts'
const first={...row,toTokenAddress:intermediate,txHash:'0x'+'7'.repeat(64)}
const second={...first,fromChainId:'137',fromTokenAddress:intermediate,createdTimeMs:123000,txHash:'0x'+'8'.repeat(64)}
const wrappedPage={transactions:[second,first],nextCursor:null}
function wrappedReceipt(){
 const proof=receipt('credit',2000000n)
 const mint=proof.receipt.logs[0]
 const topics=(from,to)=>encodeEventTopics({abi:erc20Abi,eventName:'Transfer',args:{from,to}})
 mint.topics=topics('0x'+'0'.repeat(40),market)
 proof.receipt.logs.push({...mint,address:intermediate,topics:topics(target,cash.token)})
 return proof
}
test('two bridge ids are distinct from the actual pUSD mint and do not block future funding',async()=>{
 const a=setup({page:async()=>wrappedPage,wrapTransaction:async()=>destination,linked:async()=>true,
 receipt:async leg=>leg==='source'?receipt(leg):wrappedReceipt()})
 await a.confirm((await a.prepare()).id)
 const result=await a.status()
 assert.equal(result.state,'credited')
 assert.equal(result.txHash,destination)
 assert.equal(result.creditedUnits,'2000000')
 assert.equal(a.ctx.issues.length,1)
 assert.equal(matchedHistory(wrappedPage,route,[a.ctx.store.current]),true)
 assert.equal(matchedHistory(wrappedPage,route,[a.ctx.store.current],first.txHash,true),false)
})
test('require complete unique history, correct wrapper debit and mint to the intended wallet',()=>{
 for(const page of [{...wrappedPage,nextCursor:'more'},{transactions:[first,second,second]},{transactions:[first,{...second,status:'PENDING'}]}])
  assert.equal(wrapCandidate(page,route,100000),undefined)
 const proof=wrappedReceipt().receipt
 for(const wrong of [{target:wallet},{market:wallet},{reverse:true}])
  assert.equal(verifiedWrap(proof,destination,{...route,...wrong},'2000000'),false)
 assert.equal(verifiedWrap(proof,destination,route,'1999999'),false)
 proof.logs.pop()
 assert.equal(verifiedWrap(proof,destination,route,'2000000'),false)
})

test('withdrawal verifies finalized Polygon pUSD source and rejects Base USDC logs',async t=>{
 const {reconcileSource}=await import('../api/pocket/polymarket-funding-match.ts')
 const saved=process.env.POLYMARKET_RPC_URL
 t.after(()=>{if(saved===undefined)delete process.env.POLYMARKET_RPC_URL;else process.env.POLYMARKET_RPC_URL=saved})
 process.env.POLYMARKET_RPC_URL='https://only.test.invalid'
 let calls=0,fail=false
 t.mock.method(globalThis,'fetch',async(url,opts)=>{
  assert.ok(String(url).startsWith('https://only.test.invalid'))
  const body=JSON.parse(opts.body)
  const result=req=>{
   let result
   if(req.method==='eth_chainId')result='0x89'
   else if(req.method==='eth_getBlockByNumber'){
    assert.equal(req.params[0],'finalized')
    result={number:'0x410',timestamp:'0x90'}
   }else{
    assert.equal(req.method,'eth_getLogs')
    const q=req.params[0]
    assert.equal(q.fromBlock,'0x2bc')
    assert.equal(q.toBlock,'0x410')
    assert.equal(q.address.toLowerCase(),cash.token.toLowerCase())
    assert.equal(q.topics[1],null)
    assert.equal(q.topics[2].slice(-40),target.slice(2))
    calls++
        result=[{...receipt('source').receipt.logs[0],address:fail?base.token:cash.token,transactionHash:source,blockNumber:'0x3e8',logIndex:'0x3',removed:false}]
   }
   return {jsonrpc:'2.0',id:req.id,result}
  }
  return Response.json(Array.isArray(body)?body.map(result):result(body))
 })
 assert.equal(await reconcileSource({...route,reverse:true},evidence,[]),true)
 assert.equal(calls,1)
 fail=true
 assert.equal(await reconcileSource({...route,reverse:true},evidence,[]),false)
 assert.equal(calls,2)
})
