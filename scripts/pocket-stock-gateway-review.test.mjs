import {privateKeyToAccount,generatePrivateKey} from 'viem/accounts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {keccak256} from 'viem'
import {directHash} from '../api/pocket/base-earn-direct.ts'
import {circleLinkKey} from '../api/privy-circle-link.ts'
import {stockCashReview} from '../contracts/stock-lab/cash-review.mjs'
const addr=n=>'0x'+n.repeat(40)
function fixture(signedEligibility){
 const f={allowed:true,base:'0',arc:'7',fee:'3000',now:10000,out:4235017n,signature:true,reads:0,code:'0x6000'}
 const link=chain=>({privyUserId:'user',purpose:'payment',circleWalletId:chain,chain,circleBlockchain:chain.toUpperCase(),
   circleWalletAddress:addr(chain==='base'?'1':'2')})
 const rpc={getChainId:async()=>8453,getCode:async()=>f.code}
 const deps={signedEligibility,clock:()=>f.now,wrapper:addr('3'),rpc,codeHash:keccak256(f.code),
  eligible:async()=>f.allowed,policy:async()=>f.wait?"pending":!f.blocked,quote:async()=>f.out,
  readLink:async key=>{for(const chain of ['base','arc'])if(key===circleLinkKey('user',chain))return link(chain);return null},
  request:async(url,init)=>{
   f.reads++
   const body=JSON.parse(init.body)
   if(url.endsWith('/balances'))return Response.json({token:'USDC',balances:body.sources.map(s=>({...s,balance:s.domain===6?f.base:f.arc}))})
   assert(url.endsWith('/estimate?enableForwarder=true'))
   if(f.reject)return Response.json({},{status:400})
   const spec=body[0].spec
   f.lastEstimate=directHash(spec)
   return Response.json({fees:{token:'USDC',total:'0.002',perIntent:[{domain:spec.sourceDomain,transferSpecHash:directHash(spec)}]},
    body:[{burnIntent:{spec,maxFee:f.fee,maxBlockHeight:'800'}}]})
  },
  identity:async(owner,chain)=>({link:link(chain),wallet:{address:link(chain).circleWalletAddress,id:chain,
   blockchain:chain.toUpperCase(),accountType:'SCA',custodyType:'ENDUSER',state:'LIVE'},
   client:{...rpc,getChainId:async()=>chain==='arc'?5042:8453,getBlockNumber:async()=>700n,
    readContract:async()=>f.signature?'0x1626ba7e':'0xffffffff'}})}
 return {api:stockCashReview(deps),deps,f}
}
const session={owner:'user',signature:'0xabcd',userToken:'test'}
for(const chain of ['base','arc'])test(chain+' single-source review and simulated Circle verification',async()=>{
 const {api,f}=fixture()
 if(chain==='base')Object.assign(f,{base:'7',arc:'0'})
 const q=await api.prepare('user','6000000')
 assert.equal(q.state,'preview')
 assert.equal(q.saved.order.chain,chain)
 assert.equal(q.maxDebit,'6003000')
 assert.equal(q.estimatedFee,'20000')
 assert.deepEqual(await api.validate(q.saved,session),{state:'validated',executable:false})
 for(const [change,reason] of [[{signature:false},'invalid-approval'],[{allowed:false},'ineligible'],[{fee:'4000'},'expired'],
  [{out:4192666n},'expired'],[{[chain]:'6'},'insufficient'],[{now:10120},'expired'],[{blocked:true},'unavailable']]){
  const snapshot={...f}
  Object.assign(f,change)
  assert.equal((await api.validate(q.saved,session)).state,reason)
  Object.assign(f,snapshot)
 }
 assert.equal((await api.validate({...q.saved,limit:'4000'},session)).state,'unavailable')
})
test('reject missing deployment, denied eligibility, split funding and failed estimates before review',async()=>{
 for(const [patch,state] of [[{code:'0x'},'unavailable'],[{allowed:false},'ineligible'],[{arc:'5',base:'2'},'separate-authorization-required'],
  [{blocked:true},'policy-unavailable'],[{reject:true},'unavailable'],[{arc:'6'},'insufficient']]){
  const {api,f}=fixture()
  Object.assign(f,patch)
  assert.deepEqual(await api.prepare('user','6000000'),{state,executable:false})
  if(patch.code||patch.allowed===false)assert.equal(f.reads,0)
 }
})

test('resume checks the same decision and original deadline without regenerating an order',async()=>{
 const {api,f}=fixture()
 f.wait=true
 const a=await api.prepare('user','6000000')
 assert.equal(a.state,'policy-pending')
 assert.equal(f.reads,1)
 assert.equal((await api.resume('stranger',a.handle)).state,'unavailable')
 f.now+=30
 const b=await api.resume('user',a.handle)
 assert.deepEqual(b.review,a.review)
 assert.equal((await api.resume('user',a.handle)).state,'unavailable')
 f.wait=false
 const q=await api.resume('user',b.handle)
 assert.equal(q.saved.id,a.review.id)
 assert.equal(q.saved.order.deadline,a.review.deadline)
 f.wait=true
 const c=await api.prepare('user','6000000')
 f.now+=120
 assert.equal((await api.resume('user',c.handle)).state,'expired')
})

test('eligibility travels through estimates and verification without a second issuance',async()=>{
 const signer=privateKeyToAccount(generatePrivateKey())
 let count=0
 const {api,f}=fixture({policy:addr('4'),reviewer:signer.address,issue:async(owner,order,data)=>{
  assert.equal(owner,'user')
  assert.equal(order.symbol,'NVDAc')
  count++
  return signer.signTypedData(data)
 }})
 const {saved}=await api.prepare('user','6000000')
 assert.notEqual(saved.id,saved.transferHash)
 assert.equal(f.lastEstimate,saved.transferHash)
 f.lastEstimate=null
 assert.equal((await api.validate(saved,session)).state,'validated')
 assert.equal(f.lastEstimate,saved.transferHash)
 for(const patch of [{proof:undefined},{transferHash:saved.id},{proof:'0x00'}]){
  assert.equal((await api.validate({...saved,...patch},session)).state,'unavailable')
 }
 f.blocked=true
 assert.equal((await api.validate(saved,session)).state,'unavailable')
 assert.equal(count,1)
})

test('split-only balance stops before estimating or asking the reviewer to sign',async()=>{
 let issued=0
 const {api,f}=fixture({issue:()=>{issued++}})
 Object.assign(f,{arc:'5',base:'2'})
 assert.equal((await api.prepare('user','6000000')).state,'separate-authorization-required')
 assert.equal(f.reads,1)
 assert.equal(issued,0)
})
test('Base covers principal plus fees when Arc has only the principal',async()=>{
 const {api,f}=fixture()
 Object.assign(f,{arc:'6',base:'7'})
 const review=await api.prepare('user','6000000')
 assert.equal(review.saved.order.chain,'base')
 assert.equal(f.reads,2)
})
test('pending order cannot silently switch its funding wallet',async()=>{
 const {api,f}=fixture()
 f.wait=true
 const pending=await api.prepare('user','6000000')
 Object.assign(f,{wait:false,arc:'5',base:'7'})
 assert.equal((await api.resume('user',pending.handle)).state,'expired')
 assert.equal((await api.prepare('user','6000000')).saved.order.chain,'base')
})

import {singleApprovalPurchase} from '../contracts/stock-lab/single-approval.mjs'
import {applyCashStockEvent} from '../api/circle-pocket-action-journal.ts'
const id='abcdef00-abcd-4abc-8abc-123456789012'
const approval={...session,approval:'pin'}
function flow(){
 const signer=privateKeyToAccount(generatePrivateKey())
 const {deps,f}=fixture({policy:addr('4'),reviewer:signer.address,issue:async(_,__,data)=>signer.signTypedData(data)})
 const store={actions:{}},request=deps.request
 f.reviewer=signer.address
 f.calls=[]
 deps.rpc.getBlockNumber=async()=>100n
 deps.links=async()=>({base:{id:'base',depositor:addr('1')},sources:[{domain:6,depositor:addr('1')},{domain:26,depositor:addr('2')}]})
 deps.save=e=>applyCashStockEvent(store,e,f.now*1000)
 deps.find=async()=>Object.values(store.actions)[0]
 deps.consume=async token=>token==='pin'
 deps.venue=addr('5')
 deps.venueHash=keccak256('0x6001')
 deps.policyHash=keccak256('0x6002')
 deps.rpc.getCode=async({address})=>address===deps.venue?'0x6001':address===addr('4')?'0x6002':f.code
 deps.rpc.multicall=async({contracts})=>contracts.map(({functionName})=>({
  venue:deps.venue,policy:addr('4'),verifier:addr('4'),wrapper:deps.wrapper,
  reviewer:signer.address,guardian:f.guardian??'0x681841DbdF4d0a6BBf4790750F17381169EB1072',
  TREASURY:f.treasury??'0xce5df9e1115f81a2fc2f65941b20b820d508e753',
  MINTER:'0x2222222d7164433c4c09b0b0d809a9b52c04c205',USDC:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  ROUTER:'0x698cb2b6dd822994581fea6ea4fc755d1363a92f',listed:true,stopped:!!f.disabled,
  revoked:!!f.revoked,consumed:!!f.consumed
 })[functionName])
 deps.orders={save:async(_,r)=>{f.saved=r;return id},read:async()=>f.saved,recordTransfer:async(_,__,ref)=>{f.ref=ref}}
 deps.journal={lookup:async()=>f.state,start:async({review,submit})=>{
   if(f.state)return f.state
   f.state={state:'checking'}
   f.review=await review()
   try{await submit()}catch{}
   return f.state
 }}
 deps.request=async(url,init)=>{
   if(!url.includes('/transfer?'))return request(url,init)
   f.calls.push(JSON.parse(init.body))
   if(f.timeout)throw Error('timeout')
   return Response.json({transferId:'ref'})
 }
 return {api:singleApprovalPurchase(deps),f,store}
}
for(const chain of ['base','arc'])test(chain+' single signed transfer, no second dispatch, delivery alone is not success',async()=>{
 const {api,f,store}=flow()
 if(chain==='base')Object.assign(f,{base:'7',arc:'0'})
 const q=await api.prepare('user','NVDAc','6000000')
 assert.equal(q.state,'review')
 assert.equal(q.order.chain,chain)
 assert.equal((await api.confirm('other',id,approval)).state,'unavailable')
 await Promise.all([api.confirm('user',id,approval),api.confirm('user',id,approval)])
 assert.equal(f.calls.length,1)
 assert.equal(f.calls[0].length,1)
 const [body]=f.calls[0]
 assert.deepEqual(Object.keys(body).sort(),['burnIntent','contractSigner','signature'])
 assert.equal(body.signature,session.signature)
 assert.equal(body.contractSigner,true)
 assert.equal(directHash(body.burnIntent.spec),f.saved.transferHash)
 assert.equal(f.review.proofs[0].hash,f.saved.transferHash)
 assert.equal(f.ref,'ref')
 assert.equal((await api.correlate('user',id)).state,'checking')
 f.state={state:'funded',transactions:['0x'+'a'.repeat(64)]}
 assert.equal((await api.correlate('user',id)).state,'submitted')
 assert.equal(Object.values(store.actions)[0].status,'submitted')
 assert.equal(JSON.stringify(store).includes('0xabcd"'),false)
})
test('timeout stays checking without replay',async()=>{
 const {api,f}=flow()
 f.timeout=true
 await api.prepare('user','NVDAc','6000000')
 for(let i=0;i<2;i++)assert.equal((await api.confirm('user',id,approval)).state,'checking')
 assert.equal(f.calls.length,1)
})
test('no unsupported, split, expired or unauthorized purchase fallback',async()=>{
 const {api,f}=flow()
 assert.equal((await api.prepare('user','AAPLc','6000000')).state,'unavailable')
 Object.assign(f,{base:'2',arc:'5'})
 assert.equal((await api.prepare('user','NVDAc','6000000')).state,'separate-authorization-required')
 for(const change of [{fee:'4000'},{disabled:true},{guardian:addr('9')},{treasury:addr('9')},{revoked:true},{consumed:true},{code:'0x6001'},{signature:false},{allowed:false},{now:11000},{out:1n}]){
   const {api,f}=flow()
   assert.equal((await api.prepare('user','NVDAc','6000000')).state,'review')
   Object.assign(f,change)
   assert.ok(['unavailable','invalid-approval','ineligible','expired'].includes((await api.confirm('user',id,approval)).state))
   assert.equal(f.calls.length,0)
 }
})

if(process.env.POCKET_STOCK_CLIENT)for(const chain of ['base','arc'])test(chain+' mobile reconstructs server intent and prompts once',async()=>{
 const {pathToFileURL}=await import('node:url')
 const {stockCashApproval}=await import(pathToFileURL(process.env.POCKET_STOCK_CLIENT).href)
 const {api,f}=flow()
 f.now=Math.floor(Date.now()/1000)
 if(chain==='base')Object.assign(f,{base:'7',arc:'0'})
 const q=await api.prepare('user','NVDAc','6000000')
 assert.equal(q.state,'review')
 const approve=stockCashApproval(addr('3'),addr('4'),f.reviewer)
 const display={orderId:id,wallet:addr('1'),amount:'6000000',minimum:q.order.minimumOutputUnits,maxDebit:q.maxDebit,estimatedFee:q.estimatedFee,symbol:'NVDAc'}
 let count=0
 const run=r=>approve(r,display,{chain,wallet:{accountType:'SCA',blockchain:chain.toUpperCase(),address:q.order.source}},new AbortController().signal,async({data,memo})=>{
   count++
   assert.equal(data.primaryType,'BurnIntent')
   assert.match(memo,/NVDAc/)
   assert.equal(directHash(data.message.spec),f.saved.transferHash)
   return session.signature
 })
 for(const change of [{order:{...q.order,wallet:addr('8')}},{limit:'50000'},{digest:'0x00'},{proof:'0x00'},{order:{...q.order,minimumOutputUnits:'1'}}])
    await assert.rejects(run({...q,...change}))
 assert.equal(count,0)
 assert.equal(await run(q),session.signature)
 await assert.rejects(run(q))
 assert.equal(count,1)
 assert.equal((await api.confirm('user',id,approval)).state,'checking')
 assert.equal(f.calls.length,1)
})

import {purchaseHandler} from '../contracts/stock-lab/http.mjs'
import {cashStockOrders} from '../contracts/stock-lab/order-store.mjs'
test('HTTP uses authenticated owner and rejects injected terms and missing PIN proof',async()=>{
 const {api,f}=flow()
 const call=async(body,pin,owner='user')=>{
  const handler=purchaseHandler(api,async()=>({userId:owner}))
  return handler({body,get:()=>pin},{setHeader(){},json:x=>x,status:code=>({json:x=>({...x,code})})})
 }
 const review={action:'review',symbol:'NVDAc',inputUnits:'6000000'}
 assert.equal((await call({...review,wrapper:addr('8')})).code,400)
 assert.equal((await call(review,null,'')).code,401)
 assert.equal((await call(review)).state,'review')
 const status={action:'status',orderId:id}
 assert.equal((await call(status)).state,'review')
 const confirm={action:'confirm',orderId:id,userToken:session.userToken,signature:session.signature}
 assert.equal((await call(confirm)).code,403)
 assert.equal((await call({...confirm,owner:'user'},'pin')).code,400)
 assert.equal((await call(confirm,'pin','other')).state,'unavailable')
 assert.equal(f.calls.length,0)
 assert.equal((await call(confirm,'pin')).state,'checking')
 assert.equal((await call(status)).state,'checking')
 assert.equal(f.calls.length,1)
})
test('review storage projects fields without wallet sessions or user signatures',async()=>{
 const {api,f}=flow()
 await api.prepare('user','NVDAc','6000000')
 let saved
 const orders=cashStockOrders(async(text,args)=>{
  if(text.includes('INSERT INTO')){saved=JSON.parse(args[2]);return {rows:[{id:args[0]}]}}
  return {rows:[]}
 })
 await orders.save('user',{...f.saved,...session,order:{...f.saved.order,...session}})
 assert.deepEqual(saved,f.saved)
 await assert.rejects(orders.save('other',f.saved))
})

import {managedReviewer,reviewerAddress} from '../contracts/stock-lab/managed-reviewer.mjs'
test('managed signing pins account and signs only the locally rebuilt approved order',async()=>{
 const key=privateKeyToAccount(generatePrivateKey())
 const {api,f}=flow()
 await api.prepare('user','NVDAc','6000000')
 const {order,id:hash}=f.saved
 const {eligibilityData}=await import('../contracts/stock-lab/eligibility.mjs')
 const policy=addr('4'),data=eligibilityData(hash,policy)
 let created=0,calls=0,allow=true,wrong=false
 const connect=async()=>({
  getAccount:async({name})=>{assert.equal(name,'pocket-stock-reviewer-v1');return key},
  getOrCreateAccount:async()=>{created++;return key},
  signTypedData:async({address,...typed})=>{
   calls++
   assert.equal(address,key.address)
   assert.deepEqual(typed,data)
   const sig=await (wrong?privateKeyToAccount(generatePrivateKey()):key).signTypedData(typed)
   return {signature:sig.slice(0,-2)+(sig.endsWith('1b')?'00':'01')}
  }
 })
 assert.equal(await reviewerAddress(false,{},connect),key.address)
 const options={connect,clock:()=>f.now,reviewer:key.address,policy,wrapper:addr('3'),authorize:async owner=>owner==='user'&&allow}
 const service=await managedReviewer(options)
 await assert.rejects(managedReviewer({...options,reviewer:addr('8')}))
 await assert.rejects(service.issue('other',order,data))
 await assert.rejects(service.issue('user',{...order,inputUnits:'7000000'},data))
 await assert.rejects(service.issue('user',order,eligibilityData(hash,addr('7'))))
 allow=false
 await assert.rejects(service.issue('user',order,data))
 assert.equal(calls,0)
 allow=true
 assert.equal(await service.issue('user',order,data),await key.signTypedData(data))
 assert.equal(calls,1)
 wrong=true
 await assert.rejects(service.issue('user',order,data))
 assert.equal(created,0)
 assert.equal(await reviewerAddress(true,{},connect),key.address)
 assert.equal(created,1)
})
test('reviewer configuration does not fall back to global wallet credentials',async()=>{
 await assert.rejects(reviewerAddress(false,{CDP_WALLET_SECRET:'fixture'}),/^Error: Stock reviewer unavailable$/)
 await assert.rejects(reviewerAddress(false,{},async()=>{throw Error('sensitive provider error')}),/^Error: Stock reviewer unavailable$/)
})

test('production adapter refuses a different reviewer before RPC or signing',async()=>{
 const {managedPurchaseHandler}=await import('../contracts/stock-lab/managed-purchase.mjs')
 await assert.rejects(managedPurchaseHandler({env:{POCKET_BASE_STOCK_REVIEWER:addr('1')}}),/Stock reviewer mismatch/)
 await assert.rejects(managedPurchaseHandler({env:{}}),/Stock deployment unavailable/)
})

test('production configuration and background recovery use the deployed NVDAc contract',async()=>{
 const {configured,attachCashDelivery,stockPurchaseRoute}=await import('../api/pocket/base-stock-single-route.mjs')
 const {pins}=await import('../contracts/stock-lab/nvidia-pins.mjs')
 const env={POCKET_BASE_STOCK_CASH_BUYS:'true',POCKET_BASE_STOCK_RECONCILIATION:'true',PRIVATE_RPC_URL:'https://example.invalid',
  POCKET_STOCK_LOCATION_V1:'a'.repeat(64),POCKET_STOCKS_CDP_KEY_ID:'test',POCKET_STOCKS_CDP_KEY_SECRET:'test',
  POCKET_STOCKS_CDP_WALLET_SECRET:'test',POCKET_BASE_STOCK_WRAPPER:pins.wrapper,POCKET_BASE_STOCK_POLICY:pins.policy}
 assert.equal(configured(env),true)
 for(const k of Object.keys(env))assert.ok(!configured({...env,[k]:undefined}),k)
 const r=await stockPurchaseRoute({})({},{setHeader(){},status:code=>({json:body=>({code,...body})})})
 assert.deepEqual(r,{code:503,state:'unavailable'})
 const row={ownerId:'user',idempotencyKey:'base-stock:'+id,action:'wallet.base-stock',status:'started',
  metadata:{funding:'gateway-stock',cashWrapper:pins.wrapper,cashOrderId:'0x'+'9'.repeat(64)}}
 const tx='0x'+'5'.repeat(64)
 const journal={lookup:async(owner,key)=>{assert.equal(key,'stock-direct:'+id);assert.equal(owner,'user');return {state:'funded',transactions:[tx]}}}
 const orders={read:async()=>({owner:'user',transferHash:row.metadata.cashOrderId})}
 const save=async event=>{assert.equal(event.txHash,tx);assert.equal(event.orderId,id);return true}
 assert.equal(await attachCashDelivery(row,journal,orders,save),true)
 assert.equal(await attachCashDelivery(row,journal,{read:async()=>({owner:'other'})},save),false)
 assert.equal(await attachCashDelivery({...row,status:'completed'},journal,orders,save),false)
})

test('diagnose failed forwarding without exposing order or provider data',async()=>{
 const {deps}=fixture(),original=deps.request,events=[]
 deps.report=stage=>events.push(stage)
 deps.request=async(url,init)=>url.endsWith('/balances')?original(url,init):
  Response.json({message:'private',forwardingFailure:{unestimableReason:'SIMULATION_REVERTED',revertData:'0xaf610693'}},{status:400})
 assert.deepEqual(await stockCashReview(deps).prepare('user','1000000'),{state:'unavailable',executable:false})
 assert.deepEqual(events,['wrapper-invalid-order'])
})
