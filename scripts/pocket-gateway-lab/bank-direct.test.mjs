import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {directBankGateway,bankTerms} from '../../api/pocket/gateway-bank-direct.mjs'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {transferHash} from '../../api/pocket/gateway-delivery.mjs'
import {keccak256,toHex,padHex,encodeAbiParameters} from 'viem'
const payer='0x'+'1'.repeat(40),recipient='0x'+'2'.repeat(40),arc='0x'+'4'.repeat(40)
import {prepareBaseSend} from '../../api/pocket/gateway-unified.ts'
for(const domain of [6,26])test('bank estimate overlaps holdings without authorizing a short balance '+domain,async()=>{
 const source={domain,depositor:payer}
 const calls=[]
 let release
 const gate=new Promise(resolve=>{release=resolve})
 const request=async url=>{
  calls.push(url.split('/').pop().split('?')[0])
  if(url.endsWith('/balances')){
   await gate
   return Response.json({token:'USDC',balances:[{...source,balance:'0'}]})
  }
  throw Error('estimate offline')
 }
 const review=prepareBaseSend(source,recipient,'1000000',request,true,6,true)
 try{assert.deepEqual(calls.slice().sort(),['balances','estimate'])}finally{release()}
 assert.equal((await review).state,'insufficient')
 calls.length=0
 assert.equal((await prepareBaseSend(source,recipient,'1000000',request,true,6)).state,'insufficient')
 assert.deepEqual(calls,['balances'])
})
const expiry=new Date(Date.now()+300000).toISOString()
const execution={id:'e',ownerId:'u',kind:'bank_payout',resourceId:'bank',providerReference:'p',state:'authorized',amount:'10.4',
 metadata:{funding:'gateway-direct',asset:'USDC',bankCode:'b',beneficiaryFingerprint:'f',bankLast4:'1234',accountName:'Test',amountNgn:'600',fiatCurrency:'NGN'}}
const order={intent_id:'bank',paycrest_order_id:'p',status:'pending',source_network:'base',source_token:'USDC',amount_usdc:'10.4',
 amount_ngn:'600',fiat_currency:'NGN',bank_last4:'1234',bank_account_name:'Test',refund_address:payer,payer_wallet:payer,
 valid_until:expiry,receive_address:recipient,raw:{providerAccount:{amountToTransfer:'10.400000',network:'base',currency:'USDC',validUntil:expiry,receiveAddress:recipient}}}
test('reject mismatched orders before signing',()=>{
  const terms=(e,o)=>bankTerms('u','bank',e,o,Date.now())
  const compare=(input,stored)=>terms({...execution,metadata:{...execution.metadata,amountNgn:input}},{...order,amount_ngn:stored})
  assert.doesNotThrow(()=>compare('1000','1000.00'))
  assert.doesNotThrow(()=>compare('1000.5','1000.50'))
  for(const invalid of ['1000.01','999.99','1000.001','1e3','-1000','',null,1000])
    assert.throws(()=>compare('1000',invalid))
 for(const x of [{ownerId:'wrong'},{metadata:{...execution.metadata,funding:'wallet'}},{providerReference:'other'},{state:'submitted'}])
  assert.throws(()=>terms({...execution,...x},order))
 for(const x of [{refund_address:recipient},{amount_usdc:'0.5'},{valid_until:new Date().toISOString()},{tx_hash:'existing'},{receive_address:payer},{status:'settled'}])
  assert.throws(()=>terms(execution,{...order,...x}))
 for(const x of [{memo:'required'},{network:'ethereum'},{currency:'USDT'},{amountToTransfer:'0.41'}])
  assert.throws(()=>terms(execution,{...order,raw:{providerAccount:{...order.raw.providerAccount,...x}}}))
})
for(const [currency,amount] of [['NGN','600.50'],['KES','83.35'],['UGX','2010'],['TZS','1700.25']])test('verify bank amount and currency '+currency,()=>{
 const check=(input,output,fx=currency)=>bankTerms('u','bank',{...execution,metadata:{...execution.metadata,fiatCurrency:currency,amountNgn:input}},{...order,fiat_currency:fx,amount_ngn:output},Date.now())
 assert.doesNotThrow(()=>check(amount,amount))
 assert.throws(()=>check(amount,amount,currency==='NGN'?'KES':'NGN'))
 assert.throws(()=>check(amount,'1'))
 if(currency==='UGX')assert.throws(()=>check('2010.25','2010.25'))
})
for(const domain of [6,26])test('direct delivery, domain '+domain,async()=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 try{
 let fee=70576,signedFee,recordedFee
 let permit=false,pin=false,posts=0,digest,spec
 const journal=multiJournal((q,a)=>db.query(q,a))
 await journal.lookup('u','bank-direct:old')
 await db.query("CREATE UNIQUE INDEX pocket_bank_gateway_pilot_once ON pocket_gateway_multi_v1(owner) WHERE payment LIKE 'bank-direct:%'")
 const state=structuredClone({execution,order})
 let fault='',contractStarted=false,destinationStarted=false
 const client={getChainId:async()=>{destinationStarted=true;return fault==='chain'?1:8453},
  getCode:async({blockNumber})=>{
   assert.equal(blockNumber,100n)
   await Promise.resolve()
   assert.ok(contractStarted,'signature read should overlap the code lookup')
   contractStarted=false
   return fault==='code'?'0x':'0x1234'
  },getBlockNumber:async()=>100n,
  readContract:async({args,blockNumber})=>{
   assert.equal(blockNumber,100n)
   contractStarted=true
   return fault!=='signature'&&args[0]===digest?'0x1626ba7e':'0xffffffff'
  }}
 const svc=directBankGateway('u','bank',domain,{journal,recordBankFee:async units=>{recordedFee=units},secret:randomBytes(32),authorize:async()=>pin,
  clients:{base:client,arc:{...client,getChainId:async()=>5042}},
  canAcceptMint:async()=>permit,readOwned:async()=>state,
  readLink:async key=>{const chain=key==='u:base'?'base':key==='u:arc-mainnet'?'arc':''
   return chain?{privyUserId:'u',chain,purpose:'payment',circleWalletId:chain,circleBlockchain:chain.toUpperCase(),circleWalletAddress:chain==='base'?payer:arc}:null},
  readWallet:async(_,id)=>{
   await Promise.resolve()
   assert.ok(destinationStarted,'destination reads should overlap Circle')
   destinationStarted=false
   return {id,address:id==='arc'?arc:payer,blockchain:id.toUpperCase(),state:'LIVE',custodyType:'ENDUSER',accountType:'SCA'}
  },
  request:async(url,o)=>{
    const b=JSON.parse(o.body)
    if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:b.sources.map(s=>({...s,balance:'11'}))})
    if(url.includes('/estimate?'))return Response.json({fees:{token:'USDC',total:(fee/1e6).toFixed(6),perIntent:b.map(x=>({domain,transferSpecHash:transferHash(x.spec)}))},
      body:b.map(({spec})=>({burnIntent:{spec,maxBlockHeight:'130',maxFee:String(fee)}}))})
    posts++;signedFee=b[0].burnIntent.maxFee;spec=b[0].burnIntent.spec
    if(domain===6)throw Error('lost reply')
    return Response.json({fees:{total:'0.070578',token:'USDC',perIntent:[{domain,transferSpecHash:transferHash(spec)}]}})
  }})
 await assert.rejects(svc.review())
 permit=true
 const q=await svc.review()
 digest=q.legs[0].digest
 if(process.env.POCKET_APPROVAL_FILE){
  const {approveGatewayFunding}=await import(process.env.POCKET_APPROVAL_FILE)
  const mobile={...q,...q.legs[0]}
  const chain=domain===6?'base':'arc',address=domain===6?payer:arc
  const session={chain,wallet:{address,accountType:'SCA',blockchain:chain.toUpperCase()}}
  const terms={source:chain,payment:q.payment,arc:address,base:recipient,credit:10400000n,maxDebit:10471000n,estimatedFee:70576n}
  let signed=0
  const run=t=>approveGatewayFunding(mobile,t,session,async id=>id,async({memo})=>{
   assert.match(memo,/Bank payment from Pocket Cash/)
   signed++
   return '0xab'
  })
  await assert.rejects(run({...terms,base:payer}))
  assert.equal(signed,0)
  assert.equal(await run(terms),q.payment)
  assert.equal(signed,1)
 }
 assert.equal(q.maxDebit,'10471000')
 const submit=()=>svc.confirm(q.token,'0xab')
 await assert.rejects(submit())
 pin=true
 fee=71001
 await assert.rejects(submit())
 fee=domain===26?70579:70573
 state.execution.metadata.beneficiaryFingerprint='other'
 await assert.rejects(submit())
 state.execution.metadata.beneficiaryFingerprint='f'
 for(fault of ['chain','code','signature']){
  await assert.rejects(submit())
  assert.equal(posts,0)
 }
 fault=''
 assert.equal(posts,0)
 await Promise.all([submit(),submit()])
 assert.equal(recordedFee,domain===6?undefined:'70578')
 await submit()
 assert.equal(posts,1)
 assert.equal(signedFee,'71000')
 assert.equal(spec.destinationRecipient,padHex(recipient))
 assert.equal(String(spec.value),'10400000')
 assert.equal((await svc.status()).state,'checking')
 const hash='0x'+'a'.repeat(64),blockHash='0x'+'b'.repeat(64)
 const log={address:'0x2222222d7164433c4c09b0b0d809a9b52c04c205',blockNumber:110n,blockHash,transactionHash:hash,logIndex:1,
 topics:[keccak256(toHex('AttestationUsed(address,address,bytes32,uint32,bytes32,bytes32,uint256)')),spec.destinationToken,spec.destinationRecipient,transferHash(spec)],
 data:encodeAbiParameters(['uint32','bytes32','bytes32','uint256'].map(type=>({type})),[domain,spec.sourceDepositor,spec.sourceSigner,10400000n])}
 const mint={...log,address:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',logIndex:0,
  topics:[keccak256(toHex('Transfer(address,address,uint256)')),padHex('0x00'),spec.destinationRecipient],data:toHex(10400000n,{size:32})}
 let detail={id:'p',status:'pending'},mintLogs=[mint,log],head=120n
 const quick=directBankGateway('u','bank',domain,{journal,secret:randomBytes(32),request:async()=>{throw Error('no send')},
  readOwned:async()=>state,readProviderDetail:async()=>detail,
  clients:{base:{...client,getBlockNumber:async()=>{
    reads++
    const prior=receipts
    await Promise.resolve()
    assert.equal(receipts,prior+1,'receipt starts alongside head read')
    return head
   },getBlock:async p=>{reads++;return {number:head,hash:blockHash}},getLogs:async p=>{
    if(p.toBlock==='latest'){
     probes++
     assert.equal(p.args.transferSpecHash,transferHash(spec))
     assert.equal(p.fromBlock,100n)
     return probeLogs
    }
    scans++;return p.toBlock>=110n?[log]:[]
   },
    getTransactionReceipt:async()=>{receipts++;return {status:'success',transactionHash:hash,blockNumber:110n,blockHash,logs:mintLogs}}}}})
 let receipts=0,reads=0,hints=0,scans=0,probes=0,probeLogs=[]
 const hint=()=>hints++
 assert.equal(await quick.paidBeforeFinality(hint),null)
 for(const [id,status,tx_hash] of [['other','crypto_deposited',hash],['p','order_pending',hash],['p','crypto_deposited','invalid']]){
  detail={id,status:'pending',transactionLogs:[{status,tx_hash}]}
  assert.equal(await quick.paidBeforeFinality(hint),null)
 }
 assert.equal(hints,0)
 assert.equal(probes,0)
 await db.query("UPDATE pocket_gateway_multi_v1 SET dispatched=now()-interval '6 seconds' WHERE payment=$1",[q.payment])
 detail={id:'p',status:'pending'}
 assert.equal(await quick.paidBeforeFinality(),null)
 assert.equal(probes,1)
 probeLogs=[log,log]
 assert.equal(await quick.paidBeforeFinality(),null)
 probeLogs=[log]
 head=111n
 assert.equal(await quick.paidBeforeFinality(),null)
 head=112n
 mintLogs=[log]
 await assert.rejects(quick.paidBeforeFinality())
 mintLogs=[mint,log]
 assert.deepEqual(await quick.paidBeforeFinality(),{state:'handed-off',tx:hash})
 assert.equal(await journal.bankUsed('u'),true)
 assert.equal(posts,1)
 for(const status of ['refunded','failed','expired','cancelled']){
  detail.status=status
  assert.equal(await quick.paidBeforeFinality(),null)
 }
 detail.status='pending'
 await db.query("UPDATE pocket_gateway_multi_v1 SET dispatched=now()-interval '30 seconds' WHERE payment=$1",[q.payment])
 assert.equal(await quick.paidBeforeFinality(),null)
 assert.equal(probes,5)
 state.order.gateway_handoff_tx=hash
 assert.deepEqual(await quick.paidBeforeFinality(),{state:'handed-off',tx:hash})
 assert.equal(probes,5)
 delete state.order.gateway_handoff_tx
 reads=0
 detail={id:'p',status:'pending',transactionLogs:[{status:'crypto_deposited',tx_hash:hash}]}
 assert.equal(reads,0)
 head=111n
 assert.equal(await quick.paidBeforeFinality(hint),null)
 assert.equal(hints,1)
 head=112n
 mintLogs=[log]
 await assert.rejects(quick.paidBeforeFinality())
 mintLogs=[mint,log]
 assert.deepEqual(await quick.paidBeforeFinality(),{state:'handed-off',tx:hash})
 assert.equal(await journal.bankUsed('u'),true)
 assert.equal((await svc.status()).state,'checking')
 const afterRead=reads
 state.order.gateway_handoff_tx=hash
 assert.deepEqual(await quick.paidBeforeFinality(),{state:'handed-off',tx:hash})
 assert.equal(reads,afterRead)
 for(const status of ['refunded','refunding','expired','failed','cancelled','unknown']){
  detail.status=status
  const expected=status==='unknown'?null:{state:status.startsWith('refund')?'verify-refund':'needs-review'}
  assert.deepEqual(await quick.paidBeforeFinality(),expected)
 }
 delete state.order.gateway_handoff_tx
 assert.equal(posts,1)
 detail={id:'other',status:'settled'}
 assert.equal(await quick.paidBeforeFinality(),null)
 detail={id:'p',status:'settled'}
 assert.equal((await quick.paidBeforeFinality()).tx,hash)
 assert.equal(scans,1)
 detail.transactionLogs=[{status:'crypto_deposited',tx_hash:hash}]
 assert.equal((await quick.paidBeforeFinality()).tx,hash)
 assert.equal(scans,1)
 for(const logs of [
  [{status:'crypto_deposited',tx_hash:'invalid'}],
  [{status:'crypto_deposited',tx_hash:hash},{status:'crypto_deposited',tx_hash:blockHash}],
  [{status:'order_settled',tx_hash:blockHash}]
 ]){
  const before=scans
  detail.transactionLogs=logs
  assert.equal((await quick.paidBeforeFinality()).tx,hash)
  assert.equal(scans,before+1)
 }
 detail.transactionLogs=[{status:'crypto_deposited',tx_hash:blockHash}]
 await assert.rejects(quick.paidBeforeFinality())
 detail.transactionLogs[0].tx_hash=hash
 head=111n
 assert.equal(await quick.paidBeforeFinality(),null)
 head=112n
 mintLogs=[log]
 await assert.rejects(quick.paidBeforeFinality())
 mintLogs=[{...mint,data:toHex(399999n,{size:32})},log]
 await assert.rejects(quick.paidBeforeFinality())
 mintLogs=[mint,log]
 state.execution.metadata.beneficiaryFingerprint='changed'
 await assert.rejects(quick.paidBeforeFinality())
 state.execution.metadata.beneficiaryFingerprint='f'
 assert.equal((await quick.paidBeforeFinality()).tx,hash)
 assert.equal((await svc.status()).state,'checking')
 assert.equal(posts,1)
 assert.equal(await journal.bankUsed('u'),true)
 assert.equal(await journal.bankUsed('other'),false)
 const second={owner:'u',payment:'bank-direct:second',sources:[{domain:6,depositor:payer}]}
 assert.equal((await journal.start(second)).state,'busy')
 const paid=await quick.paidBeforeFinality()
 await Promise.all([paid.afterSettlement(),paid.afterSettlement()])
 await assert.rejects(quick.status())
 state.order.status='settled'
 state.order.tx_hash=hash
 assert.deepEqual(await quick.status(),{state:'delivered',tx:hash})
 assert.equal(await quick.paidBeforeFinality(),null)
 assert.equal(await journal.bankUsed('u'),false)
 assert.equal((await journal.lookup('u',q.payment)).state,'checking')
 assert.equal((await journal.drain({})).deferred,0)
 assert.equal((await journal.drain({})).funded,0)
 await submit()
 assert.equal(posts,1)
 await db.query("UPDATE pocket_gateway_multi_v1 SET due=now() WHERE payment=$1",[q.payment])
 const wait=await journal.drain({...client,getBlock:async()=>({number:90n})})
 assert.equal(wait.overdue,1)
 assert.equal((await journal.lookup('u',q.payment)).state,'checking')
 const next={...second,review:async()=>({proofs:[],total:'400000',expiresAt:Date.now()+30000}),submit:async()=>{}}
 await journal.start(next)
 assert.equal(await journal.bankUsed('u'),true)
 await paid.afterSettlement()
 assert.equal(await journal.bankUsed('u'),true)
 await db.query("UPDATE pocket_gateway_multi_v1 SET due=CASE WHEN payment=$1 THEN now() ELSE now()+interval '1 hour' END",[q.payment])
 const result=await journal.drain({...client,getBlock:async()=>({number:120n,hash:blockHash}),
  getLogs:async()=>{throw Error('settled payout must use the recorded transaction hash')},
  getTransactionReceipt:async()=>({status:'success',transactionHash:hash,blockNumber:110n,blockHash,logs:[mint,log]})})
 assert.equal(result.funded,1)
 assert.equal(await journal.bankUsed('u'),true)
 assert.equal((await journal.lookup('u',q.payment)).state,'funded')
 assert.deepEqual(await svc.status(),{state:'delivered',tx:hash})
 state.order.tx_hash=''
 state.order.status='pending'
 assert.equal((await svc.status()).state,'awaiting-provider')
 state.order.status='refunded'
 assert.equal((await svc.status()).state,'verify-refund')
 state.order.status='settled'
 assert.deepEqual(await svc.status(),{state:'verify-funding',mintHash:hash})
 state.order.receive_address=payer
 await assert.rejects(svc.status())
 state.order.receive_address=recipient
 state.order.funding_tx_hash=blockHash
 await assert.rejects(svc.status())
 state.order.funding_tx_hash=hash
 assert.equal((await svc.status()).state,'settled')
 let sent=0
 const retry={...second,payment:'bank-direct:fourth',owner:'other',sources:[{domain:6,depositor:recipient}],review:async()=>({proofs:[],total:'400000',expiresAt:Date.now()+30000}),submit:async()=>{sent++;throw Error('response lost')}}
 await Promise.all([journal.start(retry),journal.start(retry)])
 assert.equal(sent,1)
 assert.equal(await journal.bankUsed('u'),true)
 assert.equal((await journal.lookup('u',q.payment)).state,'funded')
 assert.equal((await journal.start({...second,payment:'bank-direct:third'})).state,'busy')
 }finally{await db.close()}
})
