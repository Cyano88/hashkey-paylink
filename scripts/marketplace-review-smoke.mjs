import {encodeAbiParameters,encodeEventTopics,parseAbi,padHex,zeroAddress} from 'viem'
import {BASE_STABLECOINS} from '../src/lib/baseStablecoins.ts'
import {businessApprovalVerifier} from '../api/marketplace/gateway-approval.ts'
import {pathToFileURL} from 'node:url'
import {gatewayJournal} from '../api/marketplace/gateway-journal.ts'
import assert from 'node:assert/strict'
import {marketplaceGatewayReview} from '../api/marketplace/gateway-review.ts'
import {createMarketplaceCheckoutCollections} from '../api/marketplace/checkout-collections.ts'
import {transferHash} from '../api/pocket/gateway-delivery.mjs'
import {EVM_BUSINESS_REVENUE} from '../src/lib/platformFees.ts'
const address=n=>'0x'+String(n).repeat(40)
const payer=address(1),holding=address(2),projectId='project_a',paymentId='payment_a',checkoutId='chk_12345678'
const args=['owner',projectId,paymentId,checkoutId]
const record={marketplaceCashOnly:true,merchantName:'Lunchroom',id:checkoutId,partnerId:projectId,kind:'usdc_request',environment:'live',network:'base',recipient:holding,
 feePayer:'payer',amount:'1.90',integrity:'ab'.repeat(32),createdAt:new Date(1000).toISOString(),expiresAt:new Date(100000).toISOString()}
const book={plan:{projectId,paymentId,network:'base',asset:'USDC',amountUnits:'1900000'},
 collectionCheckout:{projectId,paymentId,checkoutId,holdingId:'holding',holdingRevision:'v1',holdingAddress:holding,
 amountUnits:'1900000',checkoutIntegrity:record.integrity,createdAt:record.createdAt,expiresAt:record.expiresAt,boundAt:2000}}
let now=3000,change=()=>{},available='2',pending='0',calls=0
const adapter=createMarketplaceCheckoutCollections({enabled:true,projectIds:[projectId],holding:{id:'holding',revision:'v1',address:holding,billsAddress:address(3)},
 read:async()=>({books:[book]}),readCheckout:async()=>record,now:()=>now})
const source={domain:26,depositor:payer}
const deps={enabled:true,open:adapter.openForCash,links:async owner=>{assert.equal(owner,'owner');return {sources:[source],base:{domain:6,depositor:payer}}},
 request:async(url,init)=>{
  calls++
  if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:[{...source,balance:available,pendingBatch:pending}]})
  assert.ok(url.endsWith('/estimate?enableForwarder=true'))
  const list=JSON.parse(init.body)
  assert.deepEqual(list.map(i=>i.spec.value),['1900000','19000'])
  change()
  return Response.json({fees:{token:'USDC',total:'0.05',perIntent:list.map(i=>({domain:26,transferSpecHash:transferHash(i.spec)}))},
   body:list.map(i=>({burnIntent:{...i,maxBlockHeight:'12345',maxFee:'30000'}}))})
 }}
const prepare=marketplaceGatewayReview(deps)
await assert.rejects(marketplaceGatewayReview({...deps,enabled:false})(...args))
await assert.rejects(prepare(...args.slice(0,3),'wrong'))
delete record.marketplaceCashOnly
await assert.rejects(prepare(...args),/does not support Pocket Cash/)
record.marketplaceCashOnly=true
assert.equal(calls,0)
const {review,authorization:a}=await prepare(...args)
assert.equal(review.merchantName,'Lunchroom')
assert.equal(review.totalUnits,'1969000')
assert.equal(review.maxDebitUnits,'1979000')
assert.equal(review.feeUnits,'69000')
assert.equal(a.fees.networkFeeUnits,'0')
assert.deepEqual(a.legs.map(l=>l.recipient),[holding,EVM_BUSINESS_REVENUE])
assert.equal(new Set(a.legs.map(l=>l.hash)).size,2)
assert.ok(!JSON.stringify(review).includes(payer))
available='1.970000'
await assert.rejects(prepare(...args),/cover/)
available='2';pending='0.01'
await assert.rejects(prepare(...args),/cover/)
pending='0';change=()=>{now=100000}
await assert.rejects(prepare(...args),/no longer open/)
now=3000;change=()=>{record.payment={status:'paid'}}
await assert.rejects(prepare(...args),/no longer open/)
delete record.payment
change=()=>{book.fundingEvidence={}}
await assert.rejects(prepare(...args),/not open/)
console.log('PASS Marketplace cash review, exact fee legs, max debit, expiry and competing payments')

delete book.fundingEvidence
change=()=>{}
const saved=new Map()
const store={
 read:async k=>structuredClone(saved.get(k)),
 mutate:async(k,fn)=>{
  const next=fn(structuredClone(saved.get(k)))
  saved.set(k,JSON.parse(JSON.stringify(next)))
  return structuredClone(next)
 }
}
const make=()=>gatewayJournal({prepare,open:adapter.openForCash,now:()=>now,store})
const j=make()
const first=await j.review(...args),reads=calls
assert.deepEqual(await make().review(...args),first)
assert.equal(calls,reads)
assert.equal(first.authorization,undefined)
const signArgs=['owner',checkoutId,first.quoteId]
await assert.rejects(j.signing('stranger',checkoutId,first.quoteId))
const sig=await j.signing(...signArgs)
assert.equal(sig.data.primaryType,'BurnIntentSet')
assert.deepEqual(sig.data.message.intents.map(i=>i.spec.value),['1900000','19000'])
assert.equal((await make().signing(...signArgs)).digest,sig.digest)
await assert.rejects(j.reserve(...signArgs,async()=>false))
now=first.reviewUntil
await assert.rejects(j.signing(...signArgs))
const refreshed=await j.review(...args)
assert.notEqual(refreshed.quoteId,first.quoteId)
await assert.rejects(j.reserve(...signArgs,async()=>true))
signArgs[2]=refreshed.quoteId
const {digest}=await j.signing(...signArgs)
const signed=await j.signing(...signArgs)
const fakeWallet={id:'wallet',address:payer,accountType:'SCA',custodyType:'ENDUSER',state:'LIVE',blockchain:'ARC'}
const signature='0x1234'
const proof={checkoutId,quoteId:refreshed.quoteId,userToken:'fixture',signature,paymentApproval:'test'}
let consumed=0
const verify=businessApprovalVerifier(j,{arc:{getChainId:async()=>5042,getBlockNumber:async()=>10n,getCode:async()=>'0x01',
 readContract:async({args})=>args[0]===digest&&args[1]===signature?'0x1626ba7e':'0xffffffff'}},{
 link:async()=>({circleWalletId:'wallet',circleWalletAddress:payer,privyUserId:'owner',chain:'arc',purpose:'payment',circleBlockchain:'ARC'}),
 wallet:async()=>fakeWallet,consume:async token=>{if(token!=='test')return false;consumed++;return true}
})
await assert.rejects(verify('owner',{...proof,signature:'0x11'}))
await assert.rejects(verify('owner',{...proof,paymentApproval:'bad'}))
assert.equal(consumed,0)
if(process.env.POCKET_ANDROID_ROOT){
 const {approveBusinessPayment}=await import(pathToFileURL(process.env.POCKET_ANDROID_ROOT+'/src/pocket/lib/pocketBusinessPayment.ts').href)
 const checkout={id:checkoutId,amountUnits:'1900000',recipient:holding,merchantName:record.merchantName,expiresAt:record.expiresAt}
 let prompts=0
 const original=Date.now
 try{
  Date.now=()=>now
  const approve=(c=checkout,r=refreshed,req=signed)=>approveBusinessPayment(c,r,req,{chain:'arc',wallet:fakeWallet},
   async(id,q,sig)=>{assert.deepEqual([id,q,sig],[checkoutId,refreshed.quoteId,signature]);return 'signed'},
   async params=>{prompts++;assert.equal(params.businessReview.merchantName,record.merchantName);assert.deepEqual(params.data,signed.data);return signature})
  await assert.rejects(approve({...checkout,recipient:address(5)}))
  await assert.rejects(approve(checkout,{...refreshed,feeUnits:'0'}))
  const changed=structuredClone(signed)
  changed.data.message.intents[1].spec.destinationRecipient='0x'+'09'.repeat(32)
  const {hashTypedData}=await import('viem')
  changed.digest=hashTypedData(changed.data)
  await assert.rejects(approve(checkout,refreshed,changed))
  assert.equal(prompts,0)
  assert.equal(await approve(),'signed')
  await assert.rejects(approve())
  assert.equal(prompts,1)
  console.log('PASS Pocket client and server signing parity, altered recipient, treasury, fee and duplicate prompt')
 }finally{Date.now=original}
}
const attempts=await Promise.allSettled([verify('owner',proof),verify('owner',proof)])
assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1)
await assert.rejects(j.signing(...signArgs))
const accepted=attempts.find(r=>r.status==='fulfilled').value
assert.deepEqual(accepted.request,[{burnIntentSet:signed.data.message,contractSigner:true,signature}])
assert.ok(!JSON.stringify([...saved.values()]).includes('"signature"'))
await assert.rejects(j.lookup(book.collectionCheckout))
const tx='0x'+'aa'.repeat(32)
const block='0x'+'bc'.repeat(32)
const token=BASE_STABLECOINS.USDC.address,minter='0x2222222d7164433c4c09b0b0d809a9b52c04c205'
const abi=parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)','event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)'])
const legs=signed.data.message.intents.map(({spec})=>({recipient:'0x'+spec.destinationRecipient.slice(-40),units:spec.value,hash:transferHash(spec)}))
 const logs=legs.flatMap(({recipient,units,hash},i)=>{
  const meta={blockHash:block,blockNumber:100n,transactionHash:tx,removed:false}
  return [{...meta,logIndex:i*2,address:token,topics:encodeEventTopics({abi,eventName:'Transfer',args:{from:zeroAddress,to:recipient}}),data:encodeAbiParameters([{type:'uint256'}],[BigInt(units)])},
   {...meta,logIndex:i*2+1,address:minter,topics:encodeEventTopics({abi,eventName:'AttestationUsed',args:{token,recipient,transferSpecHash:hash}}),data:encodeAbiParameters(['uint32','bytes32','bytes32','uint256'].map(type=>({type})),[26,padHex(payer),padHex(payer),BigInt(units)])}]
 })
const receipt={transactionHash:tx,status:'success',blockNumber:100n,blockHash:block,logs}
const chain={getChainId:async()=>8453,getTransactionReceipt:async()=>receipt,getBlock:async()=>({number:100n,hash:block,timestamp:50n})}
for(const invalid of [
 {getChainId:async()=>1},
 ...[logs.slice(0,2),logs.slice(2),[...logs,logs[0]],logs.map(l=>({...l,removed:true})),
  logs.map((l,i)=>i===0?{...l,topics:encodeEventTopics({abi,eventName:'Transfer',args:{from:zeroAddress,to:address(9)}})}:l)]
  .map(logs=>({getTransactionReceipt:async()=>({...receipt,logs})})),
 ...[{timestamp:101n},{timestamp:1n},{hash:tx},{number:99n}].map(overrides=>({getBlock:async()=>({...await chain.getBlock(),...overrides})})),
 {getBlock:async q=>q.blockTag?{number:99n}:chain.getBlock()}
]){
 await assert.rejects(j.associate(checkoutId,digest,tx,{...chain,...invalid}))
 await assert.rejects(j.lookup(book.collectionCheckout))
}
await assert.rejects(j.associate(checkoutId,sig.digest,tx,chain))
await j.associate(checkoutId,digest,tx,chain)
await make().associate(checkoutId,digest,tx,{getChainId:async()=>assert.fail('duplicate RPC')})
await assert.rejects(j.associate(checkoutId,digest,'0x'+'bb'.repeat(32),chain))
await assert.rejects(j.lookup({...book.collectionCheckout,paymentId:'wrong'}))
const evidence=await j.lookup(book.collectionCheckout)
assert.equal(evidence.plan.transactionHash,tx)
assert.equal(evidence.plan.quoteId,refreshed.quoteId)
now=999999
await assert.rejects(make().review(...args))
console.log('PASS restart, owner isolation, expired quote, failed signature, duplicate reservation, transaction binding and recovery')
