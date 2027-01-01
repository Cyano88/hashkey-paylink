import {gatewayReviewHandler} from '../../api/pocket/gateway-review.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {TransactionReceiptNotFoundError,encodeAbiParameters,padHex,keccak256,toHex,decodeFunctionData,parseAbi} from 'viem'
import {depositService} from '../../api/pocket/gateway-base-deposits.ts'
import {fastBatch,fastHook,fastQuote,fastReview,token,arcToken,gateway,messenger} from '../../api/pocket/gateway-fast-base.ts'
import {fastProof} from '../../api/pocket/gateway-fast-proof.ts'
const wallet='0x'+'11'.repeat(20),arc='0x'+'22'.repeat(20),recipient='0x'+'33'.repeat(20)
const hash='0x'+'44'.repeat(32),dest='0x'+'55'.repeat(32),blockHash='0x'+'66'.repeat(32)
const plan={arc,arcId:'arc1',providerFee:'25000',signedQuote:'0x1234',expiry:Date.now()+120000}
const params={chain:'base',walletAddress:wallet,walletId:'base1',userToken:'secret'}
const mocks={quote:async()=>({plan,validated:Promise.resolve(true)}),rate:async()=>200000000000n,balance:async()=>2000000n,estimator:async()=>async()=>'0.000001'}
test('Base gas estimate can settle down slightly but cannot underfund or apply a large cushion',async()=>{
 const {coversDepositGas}=await import('../../api/pocket/gateway-gas-quote.ts')
 for(const [gas,current,ok] of [[2000,1995,true],[2000,2001,false],[2000,1979,false],[50000,49899,false],[1,0,false],[201,200,true]])
  assert.equal(coversDepositGas(BigInt(gas),BigInt(current)),ok)
 let calls=0
 const review=await fastReview(params,arc,'arc1','1000000',{...mocks,estimator:async()=>async()=>++calls%2?'0.000001005':'0.000001'})
 assert.equal(calls,2)
 assert.equal(review.fee,'27010')
 assert.equal(review.debit,'1027010')
})
test('fee drift settles on one plan and persistent drift stops without a review',async()=>{
 for(const settles of [true,false]){
  let quotes=0,calls=0
  const request=fastReview({...params,walletId:'drift-'+settles},arc,'arc1','1000000',{...mocks,
   quote:async()=>{quotes++;return mocks.quote()},estimator:async()=>async()=>'0.00000'+Math.min(++calls,settles?4:5)})
  if(settles)assert.equal((await request).fee,'33000')
  else await assert.rejects(request,{code:'DEPOSIT_FEE_UNSTABLE'})
  assert.equal(quotes,1)
  assert.equal(calls,5)
 }
})
test('failed review logs only the failing stage',async t=>{
 const warnings=[]
 t.mock.method(console,'warn',(...args)=>warnings.push(args))
 for(const stage of ['quote','rate','balance','wallet','simulation']){
  const fail=async()=>{throw Error('private provider response')}
  const override=stage==='wallet'?{estimator:fail}:stage==='simulation'?{estimator:async()=>fail}:{[stage]:fail}
  await assert.rejects(fastReview(params,arc,'arc1','1000000',{...mocks,...override}),/private provider response/)
  assert.deepEqual(warnings.splice(0),[['[gateway] base-review '+stage]])
 }
})
test('exact debit, allowance reset, no client-supplied calls or extra transfer',async()=>{
 const review=await fastReview(params,arc,'arc1','1000000',mocks)
 assert.equal(review.debit,'1027000')
 const data=fastBatch(plan,wallet,1000000n,27000n)
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)','function approve(address,uint256)','function transfer(address,uint256)'])
 const calls=decodeFunctionData({abi,data}).args[0]
 assert.equal(calls.length,5)
 assert.equal(calls[2].target.toLowerCase(),messenger)
 assert.deepEqual([0,1,3,4].map(i=>decodeFunctionData({abi,data:calls[i].data}).args[1]),[0n,1025000n,0n,2000n])
 assert.equal((await fastReview(params,arc,'arc1','1000000',{...mocks,balance:async()=>1026999n})).code,'insufficient')
})
test('Max saves a simulation but rechecks the exact batch and accepts no stale fee',async()=>{
 const p={...params,walletId:'max-only'}
 let calls=0,gas='0.000001'
 const deps={...mocks,estimator:async()=>async()=>{calls++;return gas}}
 const first=await fastReview(p,arc,'arc1','1000000',deps)
 assert.equal(calls,2)
 calls=0
 const next=await fastReview(p,arc,'arc1',String(2000000n-BigInt(first.fee)),deps)
 assert.equal(calls,1)
 assert.equal(next.debit,'2000000')
 calls=0
 gas='0.000002'
 assert.equal((await fastReview(p,arc,'arc1','1000000',deps)).fee,'29000')
 assert.equal(calls,2)
 calls=0
 assert.equal((await fastReview(p,arc,'arc1','1971001',deps)).code,'insufficient')
 assert.equal(calls,1)
})
test('a changed ETH rate reprices the seed but still requires exact fresh simulation',async()=>{
 const p={...params,walletId:'reprice'}
 let calls=0
 const deps={...mocks,estimator:async()=>async()=>{calls++;return '0.000001'}}
 await fastReview(p,arc,'arc1','1000000',deps)
 calls=0
 const next=await fastReview(p,arc,'arc1','1000000',{...deps,rate:async()=>210000000000n})
 assert.equal(calls,1)
 assert.equal(next.fee,'27100')
})
test('simulation overlaps validation but rejected quotes cannot produce a review', {timeout:3000},async()=>{
 for(const valid of [false,true]){
  let release,started,calls=0
  const validation=new Promise(resolve=>{release=resolve})
  const simulated=new Promise(resolve=>{started=resolve})
  const q={feeTotalAmount:'25000',signedQuote:'0x1234',burnAmount:'1000000',feeToken:token,expiry:{mode:'TIMESTAMP',expiresAt:Math.floor(Date.now()/1000)+110}}
  const request=fastReview({...params,walletId:'validation'},arc,'arc1','1000000',{
   rate:mocks.rate,balance:mocks.balance,post:async path=>path.startsWith('burn')?q:validation,
   estimator:async()=>async()=>{calls++;started();return '0.000001'}
  })
  await simulated
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls,1)
  release({...q,claimable:valid})
  if(valid){assert.equal((await request).fee,'27000');assert.equal(calls,2)}
  else await assert.rejects(request,/Fast deposit unavailable/)
 }
})
test('quote must be valid and bound to source and destination',async()=>{
 const q={...plan,feeTotalAmount:'25000',burnAmount:'1000000',feeToken:token,expiry:{mode:'TIMESTAMP',expiresAt:Math.floor(Date.now()/1000)+115}}
 const quote=extra=>fastQuote(wallet,arc,'arc1','1000000',async(path,body)=>{
  if(path.startsWith('burn'))return q
  assert.equal(body.args[5],fastHook(wallet,arc))
  assert.equal(body.args[6][1],wallet)
  return {...q,claimable:true,...extra}
 })
 assert.equal((await quote({})).arc,arc)
 await assert.rejects(quote({claimable:false}))
 await assert.rejects(quote({feeTotalAmount:'26000'}))
})
test('require source logs, matching Arc deposit, finalized block and Gateway indexing',async()=>{
 const log=(tx,address,event,fields,data)=>({address,transactionHash:tx,blockHash,topics:[keccak256(toHex(event)),...fields.map(a=>padHex(a))],data})
 const source=[log(hash,'0x81d40f21f12a8f0e3252bccb954d722d4c464b64','MessageSent(bytes)',[],encodeAbiParameters([{type:'bytes'}],[fastHook(wallet,arc)])),
 ...[[messenger,1025000n],[recipient,2000n]].map(([to,n])=>log(hash,token,'Transfer(address,address,uint256)',[wallet,to],toHex(n,{size:32})))]
 const credit=log(dest,gateway,'Deposited(address,address,address,uint256)',[arcToken,arc,recipient],toHex(1000000n,{size:32}))
 const rpc=(id,logs)=>({getChainId:async()=>id,getTransactionReceipt:async({hash})=>({status:'success',transactionHash:hash,blockHash,blockNumber:100n,logs}),getBlock:async()=>({hash:blockHash,number:101n})})
 let height=99
 const read=async url=>url.endsWith('/info')?{domains:[{domain:26,chain:'Arc',network:'Mainnet',walletContract:{address:gateway},processedHeight:String(height)}]}:
 {messages:[{decodedMessage:{sourceDomain:'6',destinationDomain:'26'},forwardState:'CONFIRMED',status:'complete',forwardTxHash:dest}]}
 const verify=(logs,src=source)=>fastProof({wallet,hash,credit:'1000000',fee:'27000',recipient,fast_plan:plan},read,rpc(8453,src),rpc(5042,logs))
 assert.equal(await verify([credit]),null)
 height=100
 const sponsored={wallet,hash,credit:'1000000',fee:'25000',recipient,fast_plan:plan,sponsored:true}
 assert.equal(await fastProof(sponsored,read,rpc(8453,source.slice(0,2)),rpc(5042,[credit])),dest)
 assert.equal(await fastProof({...sponsored,sponsored:false},read,rpc(8453,source.slice(0,2)),rpc(5042,[credit])),null)
 assert.equal(await fastProof(sponsored,read,rpc(8453,source),rpc(5042,[credit])),null)
 assert.equal(await verify([]),null)
 assert.equal(await verify([credit],source.slice(1)),null)
 assert.equal(await verify([credit,credit]),null)
 assert.equal(await verify([credit]),dest)
 const row={wallet,hash,credit:'1000000',fee:'27000',recipient,fast_plan:plan}
 for(const chain of ['base','arc']){
  const baseClient=rpc(8453,source),arcClient=rpc(5042,[credit])
  const delayed=chain==='arc'?arcClient:baseClient
  delayed.getTransactionReceipt=async({hash})=>{throw new TransactionReceiptNotFoundError({hash})}
  assert.equal(await fastProof(row,read,baseClient,arcClient),null)
  delayed.getTransactionReceipt=async()=>{throw Error('provider outage')}
  await assert.rejects(fastProof(row,read,baseClient,arcClient),/provider outage/)
 }
 for(const bad of ['unfinalized','reorg','chain']){
  const client=rpc(bad==='chain'?1:5042,[credit])
  client.getBlock=async()=>({number:bad==='unfinalized'?99n:101n,hash:bad==='reorg'?dest:blockHash})
  assert.equal(await fastProof(row,read,rpc(8453,source),client),null)
 }
 let unblock
 const held=new Promise(resolve=>{unblock=resolve})
 let blocks=0
 const client=rpc(5042,[credit])
 client.getBlock=async()=>{blocks++;return {number:101n,hash:blockHash}}
 const pending=fastProof(row,async url=>{if(url.endsWith('/info'))await held;return read(url)},rpc(8453,source),client)
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(blocks,2)
 unblock()
 assert.equal(await pending,dest)
})
test('fast top-up expiry, changed wallet, duplicate confirm, cancel and recovery after restart',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 t.after(()=>db.close())
 let proofs=0
 let enabled=false,arcId='arc1',calls=0,observed={status:'awaiting_approval'},landed=false
 const deps={query:(s,a)=>db.query(s,a),fastEnabled:()=>enabled,fastReview:(...a)=>fastReview(...a,mocks),
 read:async key=>{const chain=key.endsWith(':arc-mainnet')?'arc':'base';return {privyUserId:'me',chain,purpose:'payment',circleBlockchain:chain.toUpperCase(),circleWalletId:chain==='arc'?arcId:'base1',circleWalletAddress:chain==='arc'?arc:wallet}},
 authorize:async a=>a==='valid',baseBalance:mocks.balance,create:async()=>({challengeId:'challenge-'+(++calls)}),
 inspect:async()=>observed,fastProof:async()=>{proofs++;if(proofs===2)await new Promise(r=>setTimeout(r,150));return landed?dest:null}}
 deps.verifiedCashSource=async(owner,w,c,ref,units)=>owner==='me'&&w===wallet&&c==='base'&&ref==='swap:real'&&units==='980000'
 let service=depositService(deps)
 const go=(action,body)=>service.handle('me',{action:'deposit-'+action,userToken:'secret',...body})
 const review=()=>go('review',{credit:'1000000',fast:true})
 await assert.rejects(review())
 enabled=true
 const gated={action:'deposit-review',credit:'1000000',fast:true,userToken:'secret'}
 await assert.rejects(service.handle('me',gated,'base',Promise.resolve(false)))
 await assert.rejects(service.handle('me',{...gated,action:'deposit-confirm'},'base',Promise.resolve(true)))
 assert.equal((await db.query('SELECT id FROM pocket_gateway_deposit_v1')).rows.length,0)
 const small=(credit,extra={})=>go('review',{credit,fast:true,...extra})
 assert.equal((await small('999999')).state,'minimum')
 assert.equal((await small('953000',{maxBudget:'980000',conversionRef:'swap:fake'})).state,'minimum')
 const probe=await small('500000',{maxBudget:'1000000'})
 assert.equal(probe.state,'review')
 await assert.rejects(go('confirm',{approval:'valid',id:probe.id}))
 assert.equal((await small('973000',{maxBudget:'1000000'})).debit,'1000000')
 const converted=await small('953000',{maxBudget:'980000',conversionRef:'swap:real'})
 assert.equal(converted.debit,'980000')
 assert.equal((await go('confirm',{approval:'valid',id:converted.id})).state,'approval')
 await db.query("UPDATE pocket_gateway_deposit_v1 SET state='completed',active_owner=null,active_wallet=null WHERE id=$1",[converted.id])
 assert.equal((await small('953000',{maxBudget:'980000',conversionRef:'swap:real'})).state,'minimum')
 await db.query("DELETE FROM pocket_gateway_deposit_v1 WHERE id=$1",[converted.id])
 const existing=await review()
 await db.query("UPDATE pocket_gateway_deposit_v1 SET source_chain='arc',state='settling',active_owner='me',active_wallet=wallet,fast_plan=null WHERE id=$1",[existing.id])
 const missingArc=depositService({...deps,read:async key=>key.endsWith(':arc-mainnet')?null:deps.read(key)})
 const requestMissing=()=>missingArc.handle('me',{action:'deposit-review',userToken:'test',credit:'1000000',fast:true})
 await assert.rejects(requestMissing(),{code:'ARC_DEPOSIT_PENDING'})
 await assert.rejects(review(),{code:'ARC_DEPOSIT_PENDING'})
 await db.query("DELETE FROM pocket_gateway_deposit_v1 WHERE id=$1",[existing.id])
 await assert.rejects(requestMissing(),/Recheck deposit/)
 calls=0
 let {id}=await review()
 // Both reads start together. Neither one can issue a challenge on its own.
 let ready=false,checking=false,issued=false
 const parallel=depositService({...deps,create:undefined,
  baseBalance:async()=>{checking=true;await Promise.resolve();assert.equal(ready,true);return 2000000n},
  prepareWallet:async()=>{ready=true;assert.equal(checking,true);return async()=>{issued=true;throw Error('unauthorized dispatch')}}
 })
 assert.equal((await parallel.handle('me',{action:'deposit-confirm',userToken:'test',approval:'invalid',id})).state,'unauthorized')
 assert.equal(issued,false)
 const confirm=()=>go('confirm',{approval:'valid',id})
 const status=()=>go('status',{id})
 arcId='changed'
 assert.equal((await confirm()).state,'expired')
 arcId='arc1'
 await db.query("UPDATE pocket_gateway_deposit_v1 SET expires=now()-interval '1 minute'")
 assert.equal((await confirm()).state,'expired')
 assert.equal(calls,0)
 id=(await review()).id
 await Promise.all([confirm(),confirm()])
 assert.equal(calls,1)
 assert.equal((await status()).unsigned.fast,true)
 await db.query("UPDATE pocket_gateway_deposit_v1 SET expires=now()-interval '3 minutes',fast_plan=jsonb_set(fast_plan,'{expiry}',to_jsonb($2::bigint)) WHERE id=$1",[id,Date.now()-120000])
 const readOld=records=>depositService({...deps,discover:async(c,w,r)=>{
  assert.deepEqual([c,w,r],['base','base1','gateway:'+id])
  if(records==='offline')throw Error('offline')
  return records
 }}).handle('me',{action:'deposit-status',userToken:'secret',id})
 await assert.rejects(readOld('offline'),/offline/)
 for(const rows of [null,[{state:'SENT'}],[{state:'INITIATED'}]])assert.equal((await readOld(rows)).state,'approval')
 observed={status:'pending'}
 assert.equal((await readOld([])).state,'approval')
 observed={status:'awaiting_approval'}
 assert.equal((await readOld([])).state,'expired')
 assert.equal((await service.handle('me',{action:'deposit-active'})).state,'idle')
 id=(await review()).id
 await confirm()
 observed={status:'failed',notSubmitted:true,approvalOutcome:'cancelled'}
 assert.equal((await status()).state,'cancelled')
 id=(await review()).id
 await confirm()
 observed={txHash:hash,status:'pending'}
 const firstRead=()=>go('status',{id,afterApproval:true})
 const racing=await Promise.all([firstRead(),firstRead()])
 const delays=racing.map(r=>r.retryMs).filter(Boolean)
 assert.equal(delays.length,1)
 assert.ok(delays[0]>=1000&&delays[0]<=2000)
 assert.ok(racing.every(r=>r.state==='settling'))
 assert.equal(proofs,1)
 await db.query("UPDATE pocket_gateway_deposit_v1 SET due=now() WHERE state='settling'")
 const nextCheck=await status()
 assert.equal(nextCheck.state,'settling')
 assert.ok(nextCheck.retryMs>=1000&&nextCheck.retryMs<=2900)
 await status()
 assert.equal(proofs,2)
 assert.equal((await review()).id,id)
 enabled=false
 service=depositService(deps)
 landed=true
 await db.query("UPDATE pocket_gateway_deposit_v1 SET due=now() WHERE state='settling'")
 const paid=await status()
 assert.equal(paid.state,'completed')
 assert.equal(paid.receipt.txHash,hash)
 assert.equal(paid.receipt.fast,true)
 assert.deepEqual(await status(),paid)
 assert.equal(proofs,3)
 assert.equal((await service.cashHistory('me')).length,1)
 assert.equal((await service.cashHistory('other')).length,0)
 assert.equal(calls,3) // expired, cancelled, completed; one challenge per top-up
})

test('Circle recovery releases only terminal transactions matching the challenge and deposit',async t=>{
 const {readCircleEvmChallenge}=await import('../../api/circle-solana-email.ts')
 const original=process.env.CIRCLE_API_KEY
 process.env.CIRCLE_API_KEY='fixture'
 t.after(()=>{if(original===undefined)delete process.env.CIRCLE_API_KEY;else process.env.CIRCLE_API_KEY=original})
 const input={...params,depositCheck:true,depositRef:'gateway:fixture',challengeId:'challenge'}
 let challenge={id:'challenge',status:'EXPIRED',correlationIds:['tx']}
 const valid={id:'tx',walletId:params.walletId,blockchain:'BASE',operation:'CONTRACT_EXECUTION',refId:input.depositRef,state:'CANCELLED'}
 let transaction=valid
 t.mock.method(globalThis,'fetch',async url=>{
  const path=new URL(url).pathname
  const data=path.endsWith('/wallets/base1')?{wallet:{id:'base1',address:wallet,blockchain:'BASE',accountType:'SCA'}}:
   path.endsWith('/challenges/challenge')?{challenge}:path.endsWith('/transactions/tx')?{transaction}:assert.fail('Unexpected endpoint')
  return Response.json({data})
 })
 const inspect=()=>readCircleEvmChallenge(input)
 assert.equal((await inspect()).approvalOutcome,'expired')
 for(const diff of [{id:'other'},{walletId:'other'},{refId:'other'},{state:'SENT'},{sourceAddress:arc},{txHash:hash}]){
  transaction={...valid,...diff}
  assert.notEqual((await inspect()).notSubmitted,true)
 }
 challenge={id:'other',status:'PENDING'}
 assert.equal((await inspect()).status,'pending')
 challenge={id:'challenge',status:'PENDING'}
 assert.equal((await inspect()).status,'awaiting_approval')
 challenge.correlationIds=['tx','extra']
 assert.equal((await inspect()).status,'pending')
})
test('route reads overlap profile but never issue a deposit before both gates pass',async()=>{
 for(const mode of ['ok','invalid','mismatch','route-error','wrong-wallet']){
  let release,checks=0,issued=0,out
  const profile=new Promise(resolve=>{release=resolve})
  const handler=gatewayReviewHandler({
   identity:async(req,verified)=>{
    verified('alice')
    await profile
    if(mode==='invalid')throw Error('invalid')
    return {userId:mode==='mismatch'?'other':'alice'}
   },ready:()=>true,
   canDeposit:async owner=>{checks++;assert.equal(owner,'alice');if(mode==='route-error')throw Error();return mode!=='wrong-wallet'},
   deposit:async()=>{issued++;return {state:'approval'}}
  })
  const result=handler({method:'POST',body:{action:'deposit-confirm'}},{status(n){out=n;return this},setHeader(){},json(){}})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(checks,1)
  assert.equal(issued,0)
  release();await result
  assert.equal(checks,1)
  assert.equal(issued,mode==='ok'?1:0)
  assert.equal(out,({invalid:401,mismatch:401,'route-error':503,'wrong-wallet':409})[mode])
 }
})
test('cash review only defers optional paused network history for a bounded window',async()=>{
 const {cashReviewPriority}=await import('../../api/pocket/cash-review-priority.ts')
 let now=0
 const priority=cashReviewPriority(()=>now)
 assert.equal(priority.deferHistory('ethereum'),false)
 priority.begin()
 for(const net of ['base','arc','solana'])assert.equal(priority.deferHistory(net),false)
 for(const net of ['ethereum','arbitrum','polygon'])assert.equal(priority.deferHistory(net),true)
 now=19000;priority.begin()
 now=20000;assert.equal(priority.deferHistory('ethereum'),false)
 now=30000;priority.begin();assert.equal(priority.deferHistory('ethereum'),true)
})
test('first post-approval poll reuses authentication only for a bounded status read',async()=>{
 for(const state of ['approval','settling','completed','cancelled','unsigned','normal']){
  const calls=[]
  let auth=0,out
  const handler=gatewayReviewHandler({
   identity:async()=>{auth++;return {userId:'me'}},
   deposit:async(owner,b,chain)=>{
    calls.push([owner,b.action,b.id,chain])
    if(state==='unsigned')return {id:'one',state:'approval',unsigned:{}}
    return {id:'one',state:calls.length===2?'completed':state==='normal'?'approval':state}
   }
  })
  await handler({method:'POST',body:{action:'arc-deposit-status',id:'one',afterApproval:state!=='normal'}},
   {setHeader(){},status(){return this},json(v){out=v}})
  const repeat=['approval','settling'].includes(state)
  assert.equal(auth,1)
  assert.deepEqual(calls,Array(repeat?2:1).fill(['me','deposit-status','one','arc']))
  if(repeat)assert.equal(out.state,'completed')
 }
})
test('Base pricing overlaps profile, with no duplicate quote or unauthorized commit',async()=>{
 const original=process.env
 try{
  process.env={...original,POCKET_GATEWAY_FAST_BASE:'true',POCKET_GATEWAY_ARC_DEPOSIT:'true'}
  for(const mode of ['ok','mismatch','denied','route','disconnect','quote-error']){
   let release,reads=0,writes=0,out
   const profile=new Promise(resolve=>{release=resolve})
   const handler=gatewayReviewHandler({
    identity:async(req,start)=>{start('me');await profile;if(mode==='denied')throw Error();return {userId:mode==='mismatch'?'other':'me'}},
    ready:()=>true,canDeposit:async()=>mode!=='route',
    deposit:async(id,b,chain,gate)=>{
     reads++
     if(mode==='quote-error')throw Error()
     if(await gate)writes++
     else throw Error()
     return {state:'review'}
    }
   })
   const req={method:'POST',body:{action:'deposit-review',fast:true}}
   const result=handler(req,{status(){return this},setHeader(){},json(x){out=x}})
   await new Promise(resolve=>setImmediate(resolve))
   assert.equal(reads,mode==='route'?0:1)
   assert.equal(writes,0)
   assert.equal(out,undefined)
   if(mode==='disconnect')req.aborted=true
   release();await result
   assert.equal(writes,mode==='ok'?1:0)
   assert.equal(reads,mode==='route'?0:1)
   assert.equal(out.ok,mode==='ok')
  }
 }finally{process.env=original}
})
test('Fast Base is independent of disabled legacy Base and requires Arc',async()=>{
 const original=process.env
 try{
  process.env={...original,POCKET_GATEWAY_BASE_DEPOSIT:'false',POCKET_GATEWAY_FAST_BASE:'true',POCKET_GATEWAY_ARC_DEPOSIT:'true'}
  const handler=gatewayReviewHandler({identity:async()=>({userId:'me'}),ready:()=>true,canDeposit:async()=>true,
   deposit:async()=>({state:'review'})})
  const run=async body=>{let out;await handler({method:'POST',body:{action:'deposit-review',...body}},{status(){return this},setHeader(){},json(x){out=x}});return out}
  assert.equal((await run({})).code,'wallet')
  const liveReview=await run({fast:true})
  assert.equal(liveReview.state,'review')
  assert.ok(liveReview.reviewElapsedMs>=0)
  for(const status of [401,429,503]){
   const unavailable=gatewayReviewHandler({identity:async()=>{throw Object.assign(Error(),{status})}})
   let code
   await unavailable({method:'POST',body:{action:'deposit-review'}},{status(s){code=s;return this},setHeader(){},json(){}})
   assert.equal(code,status===401?401:503)
  }
  process.env.POCKET_GATEWAY_ARC_DEPOSIT='false'
  assert.equal((await run({fast:true})).code,'wallet')
 }finally{process.env=original}
})
