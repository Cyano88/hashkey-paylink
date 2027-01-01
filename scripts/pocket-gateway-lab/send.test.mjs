import {cashSendHistory} from '../../api/pocket/gateway-send-history.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {prepareBaseSend} from '../../api/pocket/gateway-unified.ts'
import {cashSend} from '../../api/pocket/gateway-send.ts'
import {transferHash} from '../../api/pocket/gateway-delivery.mjs'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {PublicKey,Keypair} from '@solana/web3.js'
import {toHex} from 'viem'
for(const to of ['base','arc','solana'])for(const chain of ['base','arc'])for(const ownMax of [false,true])test(chain+' to '+to+(ownMax?' own Max withstands a small fee increase':' cash send binds recipient, fee, authority and one durable dispatch'),async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 try{
 process.env.POCKET_GATEWAY_SEND_SECRET=randomBytes(32).toString('hex')

 const domain=chain==='arc'?26:6,arc='0x'+'4'.repeat(40)
 const payer='0x'+'1'.repeat(40),recipient=to==='solana'?Keypair.generate().publicKey.toBase58():'0x'+'2'.repeat(40)
 const sol=to==='solana'
 const mint=new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
 const program=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
 const data=Buffer.alloc(165)
 mint.toBuffer().copy(data)
 if(sol)new PublicKey(recipient).toBuffer().copy(data,32)
 let ata
 const rpc={getGenesisHash:async()=>'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',getAccountInfo:async key=>{
  ata=key
  return {owner:program,data}
 }}
 const dest=()=>sol?toHex(ata.toBytes()):'0x'+recipient.slice(2).padStart(64,'0')
 let account=recipient,posts=0,pin=false,fee='1000',balance='1',digest,submitted
 const journal=multiJournal((q,a)=>db.query(q,a))
 const deps={journal,profile:async id=>id==='lola'?{privyUserId:'p'}:null,
 read:async key=>ownMax&&sol&&key==='u:solana'?{privyUserId:'u',chain:'solana',purpose:'payment',circleWalletId:key,circleBlockchain:'SOL',circleWalletAddress:recipient}:key==='p:solana'?{privyUserId:'p',chain:'solana',purpose:'payment',circleWalletId:key,circleBlockchain:'SOL',circleWalletAddress:account}:key==='p:arc-mainnet'?{privyUserId:'p',chain:'arc',purpose:'payment',circleWalletId:key,circleBlockchain:'ARC',circleWalletAddress:account}:key==='u:arc-mainnet'?{privyUserId:'u',chain:'arc',purpose:'payment',circleWalletId:key,circleBlockchain:'ARC',circleWalletAddress:arc}:['u:base','p:base'].includes(key)?{privyUserId:key[0],chain:'base',purpose:'payment',circleWalletId:key,
 circleBlockchain:'BASE',circleWalletAddress:key==='u:base'?payer:account}:null,
 wallet:async(token,id,c)=>({id:c==='arc'?'u:arc-mainnet':'u:base',address:c==='arc'?arc:payer,blockchain:c.toUpperCase(),state:'LIVE',custodyType:'ENDUSER',accountType:'SCA'}),
 authorize:async()=>pin,request:async(url,o)=>{
 const b=JSON.parse(o.body)
 if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map(s=>({...s,balance}))})
 if(url.includes('/estimate?'))return Response.json({fees:{token:'USDC',total:fee==='999'?'0.000999':'0.001',perIntent:b.map(x=>({domain,transferSpecHash:transferHash(x.spec)}))},
 body:b.map(({spec})=>({burnIntent:{spec,maxBlockHeight:'130',maxFee:fee}}))})
 posts++;submitted=b;throw Error('lost reply')
 }}
 const client={getChainId:async()=>8453,getCode:async()=>'0x1234',getBlockNumber:async()=>100n,
 readContract:async({args})=>args[0]===digest?'0x1626ba7e':'0xffffffff'}
 const run=async b=>{
  const r=await cashSend('u',{sourceChain:chain,destinationChain:to,...b},deps,client,{...client,getChainId:async()=>5042},rpc)
  if(b.action==='send-max'&&chain==='arc'){assert.equal(r.sourceChain,'arc');const {sourceChain,...rest}=r;return rest}
  return r
 }
 if(ownMax){
  data[108]=1
  const destWallet=sol?recipient:to==='arc'?arc:payer
  const draft={recipient:destWallet,pocketId:'',withdrawMax:'1'}
  if(!sol)await assert.rejects(run({...draft,action:'send-max',recipient}))
  const max=await run({...draft,action:'send-max'})
  assert.equal(max.credit,'998000')
  const review=await run({...draft,action:'send-review',credit:max.credit})
  assert.equal(review.maxDebit,'1000000')
  assert.equal(review.estimatedFee,'1000')
  assert.equal(review.data.message.maxFee,'2000')
  digest=review.digest;pin=true;fee='1047'
  // Prove overlap without timing assumptions or live RPCs.
  const request=deps.request
  let pricing=false,parallelPrice=false,parallelWallet=false
  const read=deps.read,readCounts=new Map()
  deps.read=async key=>{
   readCounts.set(key,(readCounts.get(key)??0)+1)
   return read(key)
  }
  deps.request=async(url,options)=>{
   if(url.includes('/estimate?')){
    pricing=true
    try{return await request(url,options)}finally{pricing=false}
   }
   if(url.endsWith('/balances'))parallelPrice=pricing
   return request(url,options)
  }
  let walletPending=false,codePending=false,parallelHeight=false,parallelSignature=false
  const wallet=deps.wallet,block=client.getBlockNumber,code=client.getCode,signature=client.readContract
  deps.wallet=async(...args)=>{parallelWallet=pricing;walletPending=true;try{return await wallet(...args)}finally{walletPending=false}}
  client.getBlockNumber=async()=>{if(walletPending)parallelHeight=true;return block()}
  client.getCode=async()=>{codePending=true;try{return await code()}finally{codePending=false}}
  client.readContract=async args=>{parallelSignature=codePending;return signature(args)}
  const signed={action:'send-confirm',recipient:destWallet,pocketId:'',credit:max.credit,payment:review.payment,token:review.token,expiresAt:review.expiresAt,signature:'0xab',approval:'a',userToken:'test'}
  const destKey=sol?'u:solana':to==='arc'?'u:arc-mainnet':'u:base'
  const tracked=deps.read
  deps.read=async key=>{
   const current=await tracked(key)
   return key===destKey&&readCounts.get(key)===2?null:current
  }
  await assert.rejects(run(signed))
  assert.equal(posts,0,'wallet unlinked before dispatch')
  deps.read=tracked
  readCounts.clear()
  parallelPrice=parallelHeight=parallelWallet=parallelSignature=false
  await run(signed)
  assert.equal(posts,1)
  assert.equal(parallelPrice,true);assert.equal(parallelHeight,!sol)
  assert.equal(parallelSignature,true)
  assert.equal(parallelWallet,true,'wallet lookup starts alongside pricing')
  assert.equal(readCounts.get('u:base'),2,'one shared snapshot and a fresh recipient check')
  assert.equal(readCounts.get('u:arc-mainnet'),to==='arc'?2:1)
  assert.equal(readCounts.get('u:solana'),sol?2:1)
  assert.equal(submitted[0].burnIntent.spec.value,max.credit)
  assert.equal((await journal.lookup('u',review.payment)).receipt.ownWallet,true)
  return
 }
 const input={action:'send-review',recipient,pocketId:'lola',credit:'400000'}
 assert.equal((await run({action:'send-balance'})).units,'1000000')
 if(sol){
  for(const state of [0,2]){data[108]=state;assert.equal((await run(input)).state,'missing-account')}
  data[108]=1
  data[32]^=1;assert.equal((await run(input)).state,'missing-account');data[32]^=1
 }
 await assert.rejects(run({...input,pocketId:'bogus'}))
 await assert.rejects(run({...input,pocketId:'',recipient:'0x'+'0'.repeat(40)}))
 assert.equal((await run({...input,pocketId:'',recipient:sol?recipient:payer})).state,'review')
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
 assert.equal(review.data.message.spec.destinationDomain,sol?5:to==='arc'?26:6)
 if(sol)assert.equal(review.data.message.spec.destinationToken,toHex(mint.toBytes()))
 else assert.equal(review.data.message.spec.destinationToken.slice(-40),to==='arc'?'3600000000000000000000000000000000000000':'833589fcd6edb6e08f4c7c32d4f71b54bda02913')
 await assert.rejects(run({...input,destinationChain:'bsc'}))
 assert.equal(review.sourceChain,chain)
 assert.equal(review.data.message.spec.sourceDomain,domain)
 if(process.env.POCKET_APPROVAL_FILE){
  const {approveGatewayFunding}=await import(process.env.POCKET_APPROVAL_FILE)
  const session={chain,wallet:{blockchain:chain.toUpperCase(),accountType:'SCA',address:chain==='base'?payer:arc}}
  const terms={destination:to,payment:review.payment,source:chain,arc:session.wallet.address,base:recipient,credit:400000n,maxDebit:401000n,estimatedFee:1000n}
  let calls=0
  const sign=async({data,sendSummary})=>{assert.ok(sendSummary.includes(recipient.slice(-6)));calls++;assert.equal(data.message.spec.destinationRecipient,dest());return '0xab'}
  const approve=t=>approveGatewayFunding(review,t,session,async(id,token,signature)=>{assert.equal(signature,'0xab');assert.equal(token,review.token);return id},sign)
  await assert.rejects(approve({...terms,destination:to==='arc'?'base':'arc'}))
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
 await assert.rejects(run({...submit,destinationChain:to==='arc'?'base':'arc'}))
 await assert.rejects(run({...submit,pocketId:'',recipient:payer}))
 await assert.rejects(run({...submit,sourceChain:chain==='base'?'arc':'base'}))
 await assert.rejects(run({...submit,credit:'200000'}))
 account=payer;await assert.rejects(run(submit));account=recipient
 fee='2000';await assert.rejects(run(submit),e=>e.unsubmittedPayment===review.payment&&e.reason==='fee');fee='1000'
 balance='0.1';await assert.rejects(run(submit));balance='1'
 assert.equal(posts,0)
 fee='999'
 await Promise.all([run(submit),run(submit)])
 assert.equal((await run(submit)).state,'checking')
 assert.equal(posts,1)
 const history=who=>cashSendHistory(who,async(sql,args)=>(await db.query(sql,args)).rows)
 assert.deepEqual(await history('another-owner'),[])
 const [pending]=await history('u')
 assert.equal(pending.chain,to)
 assert.equal(pending.recipient,recipient)
 assert.equal(pending.amount,'0.4')
 assert.equal(pending.feeAmount,'0.001')
 assert.equal(pending.feeAsset,'USDC')
 assert.ok(Number(pending.cashMaxDebit)>=0.401)
 assert.equal(pending.paycrestStatus,'processing')
 assert.equal(pending.providerReference,review.payment)
 const proof=(await db.query('SELECT proofs FROM pocket_gateway_multi_v1')).rows[0].proofs[0]
 assert.equal(proof.destinationDomain??6,sol?5:to==='arc'?26:6)
 assert.equal(proof.token,sol?toHex(mint.toBytes()):'0x'+review.data.message.spec.destinationToken.slice(-40))
 assert.equal(submitted[0].burnIntent.spec.destinationRecipient,dest())
 assert.equal((await run({action:'send-balance'})).payment,review.payment)
 assert.equal((await journal.lookup('u',review.payment)).state,'checking')
 if(sol){
  const minter=new PublicKey('GATEm5SoBJiSw1v2Pz1iPBgUYkXzCUJ27XSXhDfSyzVZ')
  const [receipt]=PublicKey.findProgramAddressSync([Buffer.from('used_transfer_spec_hash'),Buffer.from(proof.hash.slice(2),'hex')],minter)
  const {default:bs}=await import('bs58')
  const bytes=Buffer.alloc(9);bytes[0]=3;bytes.writeBigUInt64LE(BigInt(proof.units),1)
  const move={programIdIndex:3,stackHeight:3,accounts:[4,1],data:bs.encode(bytes)}
  const gateway={programIdIndex:0,stackHeight:2,accounts:[4,1,2]}
  const tx={version:1,meta:{err:null,innerInstructions:[{index:0,instructions:[gateway,move]}],
   preTokenBalances:[],postTokenBalances:[{accountIndex:1,mint:mint.toBase58(),uiTokenAmount:{amount:'0'}}]},
   transaction:{signatures:['sig'],message:{accountKeys:[minter.toBase58(),ata.toBase58(),receipt.toBase58(),'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','custody','outer'],instructions:[{programIdIndex:5,accounts:[]}]}}}
  rpc.getAccountInfo=async (key,commitment)=>{assert.ok(receipt.equals(key));assert.equal(commitment,'finalized');return {owner:minter,data:Buffer.alloc(2)}}
  rpc.getSignaturesForAddress=async()=>[{signature:'sig',confirmationStatus:'finalized',err:null}]
  rpc.getTransaction=async(_,o)=>{assert.equal(o.maxSupportedTransactionVersion,1);return tx}
  const {scanSolana}=await import('../../api/pocket/gateway-solana-delivery.mjs')
  move.stackHeight=2;assert.equal((await scanSolana([proof],proof.units,rpc)).state,'checking');move.stackHeight=3
  move.accounts[1]=4;assert.equal((await scanSolana([proof],proof.units,rpc)).state,'checking');move.accounts[1]=1
  const data=move.data;move.data=bs.encode(Buffer.alloc(9,3));assert.equal((await scanSolana([proof],proof.units,rpc)).state,'checking');move.data=data
  tx.meta.err='failed';assert.equal((await scanSolana([proof],proof.units,rpc)).state,'checking');tx.meta.err=null
  assert.equal(proof.sendReceipt.ownWallet,undefined)
  const own={...proof,sendReceipt:{...proof.sendReceipt,ownWallet:true}}
  const quick={...rpc,getAccountInfo:async (_,c)=>{assert.equal(c,'confirmed');return {owner:minter,data:Buffer.alloc(2)}},
   getSignaturesForAddress:async()=>[{signature:'sig',confirmationStatus:'confirmed',err:null}],
   getTransaction:async(_,o)=>{assert.equal(o.commitment,'confirmed');return tx}}
  const post=tx.meta.postTokenBalances[0]
  post.owner='wrong'
  assert.equal((await scanSolana([own],proof.units,quick,true)).state,'checking')
  post.owner=recipient
  assert.equal((await scanSolana([own],proof.units,quick,true)).state,'funded')
  assert.equal(proof.sendReceipt.externalSend,true)
  assert.equal((await scanSolana([proof],proof.units,quick,true)).state,'funded')
  await assert.rejects(scanSolana([{...proof,sendReceipt:{...proof.sendReceipt,externalSend:false}}],proof.units,quick,true))
  rpc.getAccountInfo=quick.getAccountInfo
  const status=()=>run({action:'send-status',payment:review.payment})
  await assert.rejects(journal.lookup('other',review.payment))
  if(chain==='arc'){
   const read=rpc.getAccountInfo
   let scans=0
   rpc.getAccountInfo=async()=>{scans++;return null}
   for(let i=0;i<4;i++){
    await db.query("UPDATE pocket_gateway_multi_v1 SET due=now()-interval '1 second'")
    assert.equal((await status()).state,'checking')
    assert.equal((await status()).state,'checking')
    assert.equal(scans,i+1)
   }
   await db.query("UPDATE pocket_gateway_multi_v1 SET due=now()-interval '1 second'")
   assert.equal((await status()).state,'checking')
   assert.equal(scans,4)
   rpc.getAccountInfo=read
   assert.equal((await journal.drain(client,null,rpc)).funded,1)
  }
  const [first,second]=await Promise.all([status(),status()])
  assert.ok([first.state,second.state].includes('sent'))
  const delivered=await status()
  assert.equal(delivered.state,'sent')
  const rows=await history('u')
  assert.equal(rows.length,1)
  assert.equal(rows[0].eventId,pending.eventId)
  assert.equal(rows[0].txHash,'sig')
  assert.equal(rows[0].paycrestStatus,'completed')
  assert.equal(delivered.txHash,'sig')
  assert.equal(delivered.receipt.recipient,recipient)
  assert.equal(delivered.receipt.network,'solana')
  assert.equal(delivered.receipt.maxDebit,'401000')
  assert.equal((await db.query('SELECT attempts FROM pocket_gateway_multi_v1')).rows[0].attempts,chain==='arc'?5:1)
  assert.equal(posts,1)
 }
 }finally{await db.close()}
})

test('only reports non-submission for the matching rejected send',async()=>{
 const {gatewayReviewHandler}=await import('../../api/pocket/gateway-review.ts')
 const payment='cash-send:11111111-1111-1111-1111-111111111111'
 const run=async(action,error)=>{
  let status=200,body
  const handler=gatewayReviewHandler({identity:async()=>({userId:'test'}),ready:()=>true,send:async()=>{throw error}})
  await handler({method:'POST',body:{action,payment}},{status(n){status=n;return this},setHeader(){},json(x){body=x}})
  return {status,body}
 }
 const rejected=Object.assign(new Error('rejected'),{unsubmittedPayment:payment,reason:'fee'})
 assert.deepEqual(await run('send-confirm',rejected),{status:200,body:{ok:true,route:'cash-send',state:'not-submitted',payment,reason:'fee'}})
 for(const [action,error] of [['send-review',rejected],['send-confirm',new Error('lost response')],['send-confirm',Object.assign(new Error(),{unsubmittedPayment:payment+'x'})]]){
  assert.deepEqual(await run(action,error),{status:503,body:{ok:false,code:'unavailable'}})
 }
})

for(const state of ['insufficient','pending'])test('parallel withdrawal pricing respects '+state+' cash even when price fails',async()=>{
 const source={domain:26,depositor:'0x'+'1'.repeat(40)}
 let estimates=0
 const request=async url=>{
  if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:[{...source,balance:'0',pendingBatch:state==='pending'?'1':'0'}]})
  estimates++
  throw Error('price unavailable')
 }
 const result=await prepareBaseSend(source,'0x'+'2'.repeat(40),'1000000',request,false,6,true)
 assert.equal(result.state,state)
 assert.equal(estimates,1)
})
