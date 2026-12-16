import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {cashSend} from '../../api/pocket/gateway-send.ts'
import {transferHash} from '../../api/pocket/gateway-delivery.mjs'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
for(const chain of ['base','arc'])test(chain+' cash send binds recipient, fee, authority and one durable dispatch',async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 try{
 process.env.POCKET_GATEWAY_SEND_SECRET=randomBytes(32).toString('hex')

 const domain=chain==='arc'?26:6,arc='0x'+'4'.repeat(40)
 const payer='0x'+'1'.repeat(40),recipient='0x'+'2'.repeat(40)
 let account=recipient,posts=0,pin=false,fee='1000',balance='1',digest,submitted
 const journal=multiJournal((q,a)=>db.query(q,a))
 const deps={journal,profile:async id=>id==='lola'?{privyUserId:'p'}:null,
 read:async key=>key==='u:arc-mainnet'?{privyUserId:'u',chain:'arc',purpose:'payment',circleWalletId:key,circleBlockchain:'ARC',circleWalletAddress:arc}:['u:base','p:base'].includes(key)?{privyUserId:key[0],chain:'base',purpose:'payment',circleWalletId:key,
 circleBlockchain:'BASE',circleWalletAddress:key==='u:base'?payer:account}:null,
 wallet:async(token,id,c)=>({id:c==='arc'?'u:arc-mainnet':'u:base',address:c==='arc'?arc:payer,blockchain:c.toUpperCase(),state:'LIVE',custodyType:'ENDUSER',accountType:'SCA'}),
 authorize:async()=>pin,request:async(url,o)=>{
 const b=JSON.parse(o.body)
 if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map(s=>({...s,balance}))})
 if(url.includes('/estimate?'))return Response.json({fees:{token:'USDC',total:'0.001',perIntent:b.map(x=>({domain,transferSpecHash:transferHash(x.spec)}))},
 body:b.map(({spec})=>({burnIntent:{spec,maxBlockHeight:'130',maxFee:fee}}))})
 posts++;submitted=b;throw Error('lost reply')
 }}
 const client={getChainId:async()=>8453,getCode:async()=>'0x1234',getBlockNumber:async()=>100n,
 readContract:async({args})=>args[0]===digest?'0x1626ba7e':'0xffffffff'}
 const run=async b=>{
  const r=await cashSend('u',{sourceChain:chain,...b},deps,client,{...client,getChainId:async()=>5042})
  if(b.action==='send-max'&&chain==='arc'){assert.equal(r.sourceChain,'arc');const {sourceChain,...rest}=r;return rest}
  return r
 }
 const input={action:'send-review',recipient,pocketId:'lola',credit:'400000'}
 assert.equal((await run({action:'send-balance'})).units,'1000000')
 await assert.rejects(run({...input,pocketId:'bogus'}))
 await assert.rejects(run({...input,pocketId:'',recipient:'0x'+'0'.repeat(40)}))
 assert.equal((await run({...input,pocketId:'',recipient:payer})).state,'review')
 assert.equal((await run({...input,credit:'999999'})).state,'insufficient')
 const max={action:'send-max',recipient,pocketId:''}
 assert.deepEqual(await run(max),{state:'maximum',credit:'999000',maxDebit:'1000000'})
 balance='0.85'
 assert.deepEqual(await run(max),{state:'maximum',credit:'849000',maxDebit:'850000'})
 balance='0.001'
 assert.equal((await run(max)).state,'insufficient')
 balance='9'
 assert.deepEqual(await run(max),{state:'maximum',credit:'8999000',maxDebit:'9000000'})
 assert.equal((await run({...input,credit:'8000000'})).maxDebit,'8001000')
 balance='1'
 assert.equal(posts,0)
 const review=await run(input)
 assert.equal(review.maxDebit,'401000')
 assert.equal(review.sourceChain,chain)
 assert.equal(review.data.message.spec.sourceDomain,domain)
 if(process.env.POCKET_APPROVAL_FILE){
  const {approveGatewayFunding}=await import(process.env.POCKET_APPROVAL_FILE)
  const session={chain,wallet:{blockchain:chain.toUpperCase(),accountType:'SCA',address:chain==='base'?payer:arc}}
  const terms={payment:review.payment,source:chain,arc:session.wallet.address,base:recipient,credit:400000n,maxDebit:401000n,estimatedFee:1000n}
  let calls=0
  const sign=async({data})=>{calls++;assert.equal(data.message.spec.destinationRecipient.slice(-40),recipient.slice(2));return '0xab'}
  const approve=t=>approveGatewayFunding(review,t,session,async(id,token,signature)=>{assert.equal(signature,'0xab');assert.equal(token,review.token);return id},sign)
  await assert.rejects(approve({...terms,base:payer}))
  await assert.rejects(approve({...terms,maxDebit:402000n}))
  assert.equal(calls,0)
  assert.equal(await approve(terms),review.payment)
  await assert.rejects(approve(terms))
  assert.equal(calls,1)
 }
 digest=review.digest
 const submit={...input,action:'send-confirm',payment:review.payment,token:review.token,expiresAt:review.expiresAt,signature:'0xab',approval:'a',userToken:'test'}
 await assert.rejects(run(submit))
 pin=true
 await assert.rejects(run({...submit,pocketId:'',recipient:payer}))
 await assert.rejects(run({...submit,sourceChain:chain==='base'?'arc':'base'}))
 await assert.rejects(run({...submit,credit:'200000'}))
 account=payer;await assert.rejects(run(submit));account=recipient
 fee='2000';await assert.rejects(run(submit));fee='1000'
 balance='0.1';await assert.rejects(run(submit));balance='1'
 assert.equal(posts,0)
 await Promise.all([run(submit),run(submit)])
 assert.equal((await run(submit)).state,'checking')
 assert.equal(posts,1)
 assert.equal(submitted[0].burnIntent.spec.destinationRecipient.slice(-40),recipient.slice(2))
 assert.equal((await run({action:'send-balance'})).payment,review.payment)
 assert.equal((await run({action:'send-status',payment:review.payment})).state,'checking')
 }finally{await db.close()}
})
