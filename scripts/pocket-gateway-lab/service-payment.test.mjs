import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {decodeFunctionData,parseAbi,encodeEventTopics,encodeAbiParameters,padHex} from 'viem'
import {multiAuthorization} from '../../api/pocket/gateway-multi.mjs'
import {earlyServiceReceipt,multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {transferHash} from '../../api/pocket/gateway-delivery.mjs'
import {claimBillHandoffs,serviceEvidence,pendingRefundIds,servicePayment,serviceDetails,serviceDelivery,serviceNeverSent} from '../../api/pocket/gateway-service-payment.ts'
import {refundBatch} from '../../api/pocket/gateway-service-refund.ts'
import {verifyServiceRefund} from '../../api/pocket/gateway-deposit-proof.ts'
import {token,gateway} from '../../api/pocket/gateway-fast-base.ts'

const payer='0x'+'1'.repeat(40),treasury='0x'+'2'.repeat(40),arc='0x'+'3'.repeat(40)
const hash='0x'+'4'.repeat(64),blockHash='0x'+'5'.repeat(64)
test('service dispatch is bound to the quote, authorized once and recovered from journal',async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE||'@electric-sql/pglite')
 const db=new PGlite()
 try{
 const query=(sql,args)=>db.query(sql,args)
 await query('create table render_durable_kv (store_key text primary key,value jsonb)')
 const pending={state:'refund_submitted',updatedAt:1,serviceCash:{revision:'valid'},refundCircleTransactionId:'submitted'}
 await query('insert into render_durable_kv values ($1,$2)',['bills',JSON.stringify({intents:{
   existing:pending,unclaimed:{...pending,state:'refund_eligible'},missing:{...pending,refundCircleTransactionId:''},
   recent:{...pending,updatedAt:Date.now()},done:{...pending,state:'refunded'}
 }})])
 assert.deepEqual(await pendingRefundIds('bills',query),['existing'])
 const journal=multiJournal(query)
 for(const [domain,kind,split] of [[6,'bill'],[26,'esim'],[26,'bill'],[26,'bill',true],[26,'esim',true]]){
  const arcAddress=split?payer:arc
  const realSplit=split&&kind==='esim'
  let rejectBase=false,expensive=false
  const price=realSplit?'0.942350':'2'
  const item={id:kind+domain+(split?"split":""),ownerId:'u',payerWallet:payer,treasuryAddress:treasury,amountUsdc:price,quoteExpiresAt:Date.now()+120000,
    price:{total:price},expiresAt:Date.now()+120000,payer,treasury}
  const service={kind,item}
  const order={...serviceDetails(service),owner:'u',state:'review',kind,destinationDomain:6}
  let digest='',pin=false,posts=0,authorized=0
  const client={getChainId:async()=>8453,getBlockNumber:async()=>100n,getCode:async()=>'0x12',
    readContract:async({args})=>!rejectBase&&args[0]===digest?'0x1626ba7e':'0xffffffff'}
  const auth=multiAuthorization({pilotOwner:'u',servicePayment:true,serviceSplit:split,sourceDomain:domain,secret:randomBytes(32),journal,
   clients:{base:client,arc:{...client,readContract:async({args})=>args[0]===digest?'0x1626ba7e':'0xffffffff',getChainId:async()=>5042}},readPayment:async()=>order,
   readLink:async key=>{
    const chain=key==='u:base'?'base':key==='u:arc-mainnet'?'arc':''
    return chain?{chain,privyUserId:'u',purpose:'payment',circleWalletId:chain,circleBlockchain:chain.toUpperCase(),circleWalletAddress:chain==='arc'?arcAddress:payer}:null
   },
   readWallet:async(_,id)=>({id,address:id==='arc'?arcAddress:payer,blockchain:id.toUpperCase(),custodyType:'ENDUSER',state:'LIVE',accountType:'SCA'}),
   authorize:async()=>{if(!pin)return false;authorized++;item.serviceCash={domain,split,revision:order.revision,authorizedAt:Date.now()};return true},
   request:async(url,o)=>{
    const b=JSON.parse(o.body)
    if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map(s=>({...s,balance:realSplit?(s.domain===26?'0.946504':'0.068539'):split?'1.1':'5'}))})
    if(url.includes('/estimate?'))return Response.json({fees:{token:'USDC',total:expensive?'0.081781':realSplit?'0.068368':'0.001',perIntent:b.map(x=>({domain:x.spec.sourceDomain,transferSpecHash:transferHash(x.spec)}))},
      body:b.map(({spec})=>({burnIntent:{spec,maxBlockHeight:'130',maxFee:realSplit?(spec.sourceDomain===26?(expensive?'71781':'58368'):'11000'):'1000'}}))})
    posts++
    if(split){
     assert.equal(b.length,1)
     assert.equal(b[0].burnIntentSet.intents.length,2)
     return Response.json({fees:{token:'USDC',total:realSplit?'0.068368':'0.001',perIntent:b[0].burnIntentSet.intents.map(i=>({domain:i.spec.sourceDomain,transferSpecHash:transferHash(i.spec)}))}})
    }
    assert.equal(b[0].burnIntent.spec.destinationRecipient,padHex(treasury))
    throw Error('lost response')
   }})
  if(realSplit){
   expensive=true
   await assert.rejects(auth.prepare('u',order.payment),error=>{
    assert.equal(error.message,'cash-insufficient')
    assert.deepEqual(error.shortfall,{payment:order.payment,expiresAt:error.shortfall.expiresAt,estimatedFee:'81781',maxDebit:'1025131',credit:'942350'})
    return true
   })
   assert.equal(posts,0)
   assert.equal(authorized,0)
   expensive=false
  }
  const review=await auth.prepare('u',order.payment)
  digest=split?review.set.digest:review.legs[0].digest
  const confirm=()=>auth.confirm('u',order.payment,review.token,[{domain,signature:'0xab'}])
  await assert.rejects(confirm)
  pin=true
  order.total='3000000'
  await assert.rejects(confirm)
  order.total=realSplit?'942350':'2000000'
  if(split){
   rejectBase=true
   await assert.rejects(confirm)
   rejectBase=false
   assert.equal(authorized,0)
   if(realSplit)assert.equal(review.maxDebit,'1011718')
  }
  assert.equal(posts,0)
  await Promise.all([confirm(),confirm()])
  await confirm()
  assert.equal(authorized,1)
  assert.equal(posts,1)
  item.state='awaiting_payment'
  assert.equal(await serviceNeverSent(service,query),false)
  assert.equal(await serviceDelivery(service,query),null)
  const proofs=(await query('select proofs from pocket_gateway_multi_v1 where payment=$1',[order.payment])).rows[0].proofs
  const [proof,other]=proofs
  const blockNumber=BigInt(proof.cursor)+4n
  const commonLog={blockNumber,blockHash,transactionHash:hash}
  const att={...commonLog,address:proof.minter,logIndex:1,
   topics:encodeEventTopics({abi:parseAbi(['event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)']),
    eventName:'AttestationUsed',args:{token:proof.token,recipient:proof.recipient,transferSpecHash:proof.hash}}),
   data:encodeAbiParameters([{type:'uint32'},{type:'bytes32'},{type:'bytes32'},{type:'uint256'}],[domain,proof.source,proof.source,BigInt(proof.units)])}
  const mint={...commonLog,address:proof.token,logIndex:2,
   topics:encodeEventTopics({abi:parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)']),eventName:'Transfer',args:{from:'0x'+'0'.repeat(40),to:proof.recipient}}),
   data:encodeAbiParameters([{type:'uint256'}],[BigInt(proof.units)])}
  let finalHeight=blockNumber-1n,logs=[att]
  const second=split?{...att,topics:[...att.topics.slice(0,-1),other.hash],logIndex:3,
    data:encodeAbiParameters([{type:'uint32'},{type:'bytes32'},{type:'bytes32'},{type:'uint256'}],[other.domain,other.source,other.source,BigInt(other.units)])}:null
  const base={...client,getBlockNumber:async()=>blockNumber+2n,getLogs:async({args})=>args.transferSpecHash===proof.hash?[att]:[second],
    getBlock:async()=>({number:finalHeight,hash:blockHash}),
    getTransactionReceipt:async()=>({...commonLog,status:'success',logs})}
  const scan=async(target)=>{
    await query('update pocket_gateway_multi_v1 set due=now() where payment=$1',[order.payment])
    return journal.drain(base,null,undefined,target)
  }
  const target={owner:'u',payment:order.payment}
  const previous=process.env.POCKET_SERVICE_FAST_RECEIPTS
  try{
    delete process.env.POCKET_SERVICE_FAST_RECEIPTS
    assert.equal(earlyServiceReceipt('u',order.payment),kind==='bill')
    assert.equal(earlyServiceReceipt('other',order.payment),kind==='bill')
    if(kind==='esim')process.env.POCKET_SERVICE_FAST_RECEIPTS='true'
    assert.equal((await scan(target)).funded,0,'attestation alone cannot release a bill')
    logs=[att,mint]
    if(split){
     assert.equal((await scan(target)).funded,0,'partial payment')
     logs.push(second)
     assert.equal((await scan(target)).funded,0,'one mint cannot satisfy both credits')
     logs.push({...mint,logIndex:4,data:encodeAbiParameters([{type:'uint256'}],[BigInt(other.units)])})
    }
    assert.equal((await scan({...target,owner:'wrong'})).funded,0)
    const originalBlock=base.getBlock
    base.getBlock=async()=>({number:finalHeight,hash:'0x'+'a'.repeat(64)})
    assert.equal((await scan(target)).funded,0,'reject noncanonical mint')
    assert.equal(await serviceDelivery(service,query),null)
    base.getBlock=originalBlock
    assert.equal((await scan(split?undefined:target)).funded,1)
    assert.equal(await serviceDelivery(service,query),hash)
    if(split)assert.equal((await serviceEvidence(service,query)).fee,realSplit?"68368":"1000")
    assert.equal(await serviceEvidence(service,query,true),null,'refund requires finality')
    assert.deepEqual(await claimBillHandoffs(query,'service:bill:other'),[])
    const claims=await Promise.all([claimBillHandoffs(query,target.payment),claimBillHandoffs(query)])
    assert.deepEqual(claims.flat().map(r=>r.payment),kind==='bill'?[target.payment]:[])
    assert.deepEqual(await claimBillHandoffs(query),[],'handoff lease excludes concurrent checks')
    process.env.POCKET_SERVICE_FAST_RECEIPTS='false'
    assert.equal(await serviceDelivery(service,query),null,'unfinalized evidence gated')
    assert.equal((await scan()).funded,0)
    finalHeight=blockNumber
    assert.equal((await scan()).funded,1)
    assert.equal((await serviceEvidence(service,query,true)).tx,hash)
    assert.equal(posts,1)
  }finally{
    if(previous===undefined)delete process.env.POCKET_SERVICE_FAST_RECEIPTS
    else process.env.POCKET_SERVICE_FAST_RECEIPTS=previous
  }
  assert.equal(await serviceDelivery(service,query),hash)
  item.ownerId='other'
  await assert.rejects(serviceDelivery(service,query))
 }
 }finally{await db.close()}
})
test('service refund grants exact allowance, deposits for payer, clears allowance',()=>{
 const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
  'function approve(address,uint256)','function depositFor(address,address,uint256)'])
 const [calls]=decodeFunctionData({abi,data:refundBatch(payer,'2.000001')}).args
 assert.deepEqual(calls.map(c=>c.target.toLowerCase()),[token,token,gateway,token])
 assert.deepEqual(calls.map(c=>decodeFunctionData({abi,data:c.data}).args.map(x=>typeof x==='string'?x.toLowerCase():x)),
  [[gateway,0n],[gateway,2000001n],[token,payer,2000001n],[gateway,0n]])
 assert.throws(()=>refundBatch(payer,'0'))
})
test('refund waits for the exact recipient, treasury, canonical block and Gateway indexing',async()=>{
 const abi=parseAbi(['event Deposited(address indexed token,address indexed depositor,address indexed sender,uint256 value)',
   'event Transfer(address indexed from,address indexed to,uint256 value)'])
 const log=(address,eventName,args)=>({address,topics:encodeEventTopics({abi,eventName,args}),
  data:encodeAbiParameters([{type:'uint256'}],[2000001n]),transactionHash:hash,blockHash,removed:false})
 const logs=[log(token,'Transfer',{from:treasury,to:gateway}),log(gateway,'Deposited',{token,depositor:payer,sender:treasury})]
 const client={getChainId:async()=>8453,getTransactionReceipt:async()=>({transactionHash:hash,blockHash,blockNumber:100n,status:'success',logs}),
  getBlock:async()=>({number:100n,hash:blockHash})}
 let processedHeight='99'
 const check=(wallet=payer,sender=treasury,credit='2000001')=>verifyServiceRefund(wallet,sender,credit,hash,client,
  async()=>Response.json({domains:[{domain:6,network:'Mainnet',chain:'Base',walletContract:{address:gateway},processedHeight}]}))
 assert.equal(await check(),false)
 processedHeight='100'
 assert.equal(await check(),true)
 assert.equal(await check(arc),false)
 assert.equal(await check(payer,arc),false)
 assert.equal(await check(payer,treasury,'2000000'),false)
 logs[0].removed=true
 assert.equal(await check(),false)
})

test('missing identity cannot prepare or submit a service payment',async()=>{
 for(const action of ['cash-prepare','cash-confirm'])for(const owner of [undefined,'',' ']){
  await assert.rejects(servicePayment(owner,{action},treasury,async()=>assert.fail('unauthorized read'),async()=>assert.fail('unauthorized reserve')),/Payment unavailable/)
 }
})
