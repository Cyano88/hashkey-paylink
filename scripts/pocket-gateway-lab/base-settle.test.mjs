import test from 'node:test'
import assert from 'node:assert/strict'
import {depositService} from '../../api/pocket/gateway-base-deposits.ts'
import {verifyBaseDeposit} from '../../api/pocket/gateway-deposit-proof.ts'
import {padHex,keccak256,toHex} from 'viem'
const wallet='0x'+'1'.repeat(40),recipient='0x'+'2'.repeat(40),hash='0x'+'3'.repeat(64),blockHash='0x'+'4'.repeat(64)
const gateway='0x77777777dcc4d5a8b6e418fd04d8997ef11000ee',usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const log=(address,signature,fields,value)=>({address,transactionHash:hash,blockHash,topics:[keccak256(toHex(signature)),...fields.map(a=>padHex(a))],data:toHex(value,{size:32})})
for(const chain of ['base','arc']){
const usdc=chain==='arc'?'0x3600000000000000000000000000000000000000':'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',domain=chain==='arc'?26:6
const logs=[log(usdc,'Transfer(address,address,uint256)',[wallet,gateway],500000n),
 log(gateway,'Deposited(address,address,address,uint256)',[usdc,wallet,wallet],500000n),
 log(usdc,'Transfer(address,address,uint256)',[wallet,recipient],2000n)]
test(chain+' receipt, canonical block, exact self-deposit, gas transfer and Gateway indexing are all required',async()=>{
 const proof={chain,wallet,recipient,hash,credit:'500000',fee:'2000'}
 let height=99,entries=logs,available='0.5',tip=101n
 const base={getChainId:async()=>chain==='arc'?5042:8453,getTransactionReceipt:async()=>({status:'success',transactionHash:hash,blockHash,blockNumber:100n,logs:entries}),
 getBlock:async()=>({number:tip,hash:blockHash})}
 const request=async url=>Response.json(url.endsWith('/info')?{domains:[{domain,chain:chain==='arc'?'Arc':'Base',network:'Mainnet',walletContract:{address:gateway},processedHeight:String(height)}]}:
 {token:'USDC',balances:[{domain,depositor:wallet,balance:available}]})
 const verify=()=>verifyBaseDeposit(proof,base,request)
 assert.equal(await verify(),false)
 height=101;assert.equal(await verify(),true)
 assert.equal(await verifyBaseDeposit({...proof,chain:chain==='arc'?'base':'arc'},base,request),false)
 tip=99n;assert.equal(await verify(),false);tip=101n
 available='0.49';assert.equal(await verify(),false);available='0.5'
 for(entries of [logs.slice(1),logs.slice(0,2),[...logs,logs[0]],[logs[0],logs[2]],[logs[0],{...logs[1],removed:true},logs[2]]])assert.equal(await verify(),false)
})
test(chain+' one-shot approval, cancellation, restart and interrupted dispatch',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 t.after(()=>db.close())
 let sends=0,fee='2000',state={status:'pending'},verified=false,fail=false
 const query=(sql,args)=>db.query(sql,args)
 const deps={query,read:async()=>({privyUserId:'me',chain,purpose:'payment',circleBlockchain:chain.toUpperCase(),circleWalletId:'w',circleWalletAddress:wallet}),
  quote:async()=>({credit:'1000000',fee,debit:'1002000',validMs:30000}),
  authorize:async token=>token==='valid',
  create:async p=>{sends++;assert.equal(p.chain,chain);assert.ok(p.callData.startsWith('0x'));assert.equal(p.refId,'gateway:'+p.idempotencyKey);if(fail)throw Error('dropped');return {challengeId:'challenge-'+sends}},
  inspect:async()=>state,verify:async()=>verified}
 const s=depositService(deps)
 const active=()=>depositService(deps).handle('me',{action:'deposit-active'})
 assert.equal((await active()).state,'idle')
 const go=(action,input={})=>s.handle('me',{action:'deposit-'+action,userToken:'private',...input},chain)
 assert.equal((await go('review',{credit:'999999'})).state,'minimum')
 const review=()=>go('review',{credit:'1000000'})
 if(chain==='arc'){
  const arcService=depositService({...deps,create:async()=>({challengeId:'net-sol-challenge'}),verifiedCashSource:async(o,w,c,ref,u)=>o==='me'&&w===wallet&&c==='arc'&&ref==='verified-sol'&&u==='980000',
   available:async()=>1000000n,quote:async(_,budget)=>({credit:String(BigInt(budget)-2000n),debit:budget,fee:'2000',validMs:30000})})
  const arcReview=(budget,fundingRef)=>arcService.handle('me',{action:'deposit-review',userToken:'private',budget,...(fundingRef?{fundingRef}:{})},'arc')
  assert.equal((await arcReview('1000000')).credit,'998000')
  assert.equal((await arcReview('980000','fake')).state,'minimum')
  assert.equal((await arcReview('979999','verified-sol')).state,'minimum')
  const net=await arcReview('980000','verified-sol')
  assert.equal(net.credit,'978000')
  assert.equal((await arcService.handle('me',{action:'deposit-confirm',id:net.id,userToken:'private',approval:'valid'},'arc')).state,'approval')
  await db.query("UPDATE pocket_gateway_deposit_v1 SET state='cancelled',active_owner=null,active_wallet=null WHERE id=$1",[net.id])
  assert.equal((await arcReview('980000','verified-sol')).state,'review')
  sends=0
  let estimates=0,available=1001999n
  const fixed=depositService({...deps,create:async p=>{await deps.create(p);return {challengeId:'fixed-challenge'}},available:async()=>available,quote:async(...args)=>{estimates++;assert.equal(args[5],true);return deps.quote()}})
  const run=(action,body)=>fixed.handle('me',{action:'deposit-'+action,userToken:'private',...body},chain)
  await assert.rejects(run('review',{budget:'1002001'}))
  assert.equal((await run('review',{budget:'999999'})).state,'minimum')
  const q=await run('review',{budget:'1002000'})
  const submit=()=>run('confirm',{id:q.id,approval:'valid'})
  assert.equal((await submit()).state,'expired')
  available=1002000n
  assert.equal((await submit()).state,'approval')
  state={status:'awaiting_approval'}
  assert.deepEqual((await run('status',{id:q.id})).unsigned,{credit:'1000000',fee:'2000'})
  await assert.rejects(run('confirm',{id:q.id,approval:'invalid',resume:true}))
  assert.equal((await run('confirm',{id:q.id,approval:'valid',resume:true})).challengeId,'fixed-challenge')
  state={status:'pending'}
  assert.equal((await run('status',{id:q.id})).unsigned,undefined)
  assert.equal((await run('confirm',{id:q.id,approval:'valid',resume:true})).challengeId,undefined)
  assert.equal(estimates,2);assert.equal(sends,1)
  state={status:'failed',notSubmitted:true,approvalOutcome:'cancelled'}
  assert.equal((await run('status',{id:q.id})).state,'cancelled')
  state={status:'pending'};sends=0
 }
 let {id}=await review()
 await assert.rejects(s.handle('me',{action:'deposit-confirm',id,userToken:'private',approval:'valid'},chain==='arc'?'base':'arc'))
 const confirm=(approval='valid')=>go('confirm',{approval,id})
 const status=()=>go('status',{id})
 fee='2001';assert.equal((await confirm()).state,'expired');fee='2000'
 assert.equal((await confirm('wrong')).state,'unauthorized')
 assert.equal(sends,0)
 const confirmations=await Promise.all([confirm(),confirm()])
 assert.deepEqual(await active(),{id,state:'approval',...(chain==='arc'?{chain}:{})})
 assert.equal(sends,1);assert.equal(confirmations.filter(x=>x.challengeId).length,1)
 assert.equal((await review()).id,id)
 state={status:'failed',notSubmitted:true,approvalOutcome:'cancelled'}
 assert.equal((await status()).state,'cancelled')
 assert.equal((await confirm()).state,'cancelled')
 id=(await review()).id
 await confirm()
 state={status:'pending',txHash:hash}
 assert.equal((await status()).state,'settling')
 const schedule=async()=> (await query("SELECT settlement_checks,extract(epoch from due-now()) AS wait FROM pocket_gateway_deposit_v1 WHERE state='settling'")).rows[0]
 const first=await schedule()
 assert.equal(first.settlement_checks,1)
 assert.ok(chain==='arc'?Number(first.wait)<=2:Number(first.wait)>30)
 await Promise.all([status(),status()])
 assert.equal((await schedule()).settlement_checks,1)
 const restart=depositService(deps)
 await query("UPDATE pocket_gateway_deposit_v1 SET due=now() WHERE state='settling'")
 verified=true;await restart.drain()
 const history=await restart.cashHistory('me')
 assert.equal(history.length,chain==='arc'?1:0)
 assert.deepEqual(await restart.cashHistory('other'),[])
 if(chain==='arc'){
  assert.equal(history[0].cashReceivedAmount,'1');assert.equal(history[0].amount,'1.002')
  assert.equal(history[0].feeAmount,'0.002');assert.equal(history[0].txHash,hash)
  assert.ok((await import('../../src/pocket/lib/pocketSchemas.ts')).isPocketActivityRow(history[0]))
 }
 const events=await restart.cashEvents('me')
 assert.equal(events.length,chain==='arc'?1:0)
 if(chain==='arc'){assert.equal(events[0].credit,'1000000');assert.ok(Number(events[0].credited_ms)>0)}
 assert.deepEqual(await restart.cashEvents('other'),[])
 const completed=await status()
 assert.equal(completed.state,'completed')
 assert.deepEqual(completed.receipt,{credit:'1000000',fee:'2000',txHash:hash,chain})
 assert.equal((await active()).state,'idle')
 assert.equal((await confirm()).state,'completed')
 assert.equal(sends,2)
 id=(await review()).id;fail=true
 await assert.rejects(confirm())
 assert.equal((await status()).state,'creating')
 assert.equal((await confirm()).state,'creating')
 assert.equal((await review()).id,id)
 assert.equal(sends,3)
 // Lost response, then app closed. No credential or second dispatch.
 let count=0,results=[]
 const worker=depositService({...deps,discover:async(c,w,r)=>{
  assert.equal(c,chain);assert.equal(w,'w');assert.equal(r,'gateway:'+id)
  count++;return results
 }})
 const candidate={id:'test',refId:'gateway:'+id,blockchain:chain.toUpperCase(),operation:'CONTRACT_EXECUTION',walletId:'w',txHash:'0x'+'e'.repeat(64)}
 const retry=async()=>{await query("UPDATE pocket_gateway_deposit_v1 SET due=now()-interval '1 second' WHERE id=$1",[id]);await worker.drain()}
 for(results of [[],[candidate,candidate],[{...candidate,walletId:'other'}],[{...candidate,refId:'wrong'}]]){
  await retry();assert.equal((await active()).state,'creating')
 }
 await worker.drain();assert.equal(count,4)
 verified=false;results=[candidate];await retry()
 assert.equal((await active()).state,'settling')
 verified=true;await retry();assert.equal((await active()).state,'idle')
 assert.equal((await status()).state,'completed');assert.equal(sends,3)
 fail=false;id=(await review()).id;await confirm()
 results=[{...candidate,refId:'gateway:'+id,state:'FAILED',txHash:undefined}]
 await retry();assert.equal((await status()).state,'failed');assert.equal((await active()).state,'idle')
 const rows=(await query('SELECT * FROM pocket_gateway_deposit_v1')).rows
 assert.ok(!JSON.stringify(rows).includes('private'))
})

}
