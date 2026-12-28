import test from 'node:test'
import assert from 'node:assert/strict'
import {marketSignerPlan as plan,isMarketSigner} from '../api/pocket/polymarket-signer.ts'
import {developerAdditionalWallet as recover} from '../api/pocket/developer-wallet-recovery.ts'
import {additionalAlignmentPlan as align} from '../api/pocket/wallet-additional-alignment.ts'
const base={id:'base',address:'0x'+'1'.repeat(40),blockchain:'BASE',state:'LIVE',accountType:'SCA',
  scaCore:'circle_6900_singleowner_v4',createDate:'2026-10-01T00:00:00Z'}
const polygon={...base,id:'payment',blockchain:'MATIC'}
const link={privyUserId:'u',circleWalletId:base.id,circleWalletAddress:base.address,chain:'base',purpose:'payment',circleBlockchain:'BASE'}
const signer={id:'signer',blockchain:'MATIC',accountType:'EOA',state:'LIVE',refId:'pocket:polymarket:signer:v1',address:'0x'+'2'.repeat(40)}
const prior={walletId:signer.id,address:signer.address}
test('retry and lost response reuse the same challenge request, never select the SCA',()=>{
 const wallets=[base,polygon]
 const first=plan('u',link,wallets)
 assert.equal(first.state,'needsApproval')
 assert.equal(first.request.accountType,'EOA')
 assert.deepEqual(first.request.blockchains,['MATIC'])
 assert.equal(first.request.metadata[0].refId,signer.refId)
 assert.match(first.request.idempotencyKey,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/)
 assert.deepEqual(plan('u',link,[polygon,base]),first)
 assert.notDeepEqual(plan('v',{...link,privyUserId:'v'},wallets),first)
 assert.deepEqual(plan('u',link,[...wallets,signer]),{state:'verify',...prior})
 assert.deepEqual(plan('u',link,[...wallets,signer],prior),{state:'verify',...prior})
 assert.throws(()=>plan('u',link,wallets,prior))
})
test('market role is isolated from original payment recovery and alignment',()=>{
 const mixed=[base,polygon,signer]
 assert.equal(recover(mixed,'polygon',base),polygon)
 assert.equal(align(base,mixed,'polygon').wallet,polygon)
 assert.equal(recover([base,signer],'polygon',base),undefined)
 assert.deepEqual(align(base,[base,signer],'polygon'),align(base,[base],'polygon'))
 assert.deepEqual(mixed.filter(w=>!isMarketSigner(w)),[base,polygon])
 for(const change of [{blockchain:'ETH'},{refId:signer.refId+'x'},{accountType:'SCA'}])
   assert.equal(isMarketSigner({...signer,...change}),false)
 assert.throws(()=>recover([base,polygon,{...signer,refId:'other'}],'polygon',base))
})
test('reject missing, ambiguous, unowned or changed signer and account records',()=>{
 const mixed=[base,polygon,signer]
 for(const patch of [{state:'FROZEN'},{address:base.address},{refId:'other'},{blockchain:'BASE'},{accountType:'SCA'},{id:base.id}])
   assert.throws(()=>plan('u',link,[base,polygon,{...signer,...patch}]))
 for(const patch of [{circleWalletAddress:signer.address},{privyUserId:'other'},{purpose:'agent'},{chain:'polygon'}])
   assert.throws(()=>plan('u',{...link,...patch},mixed))
 assert.throws(()=>plan('u',link,mixed,{...prior,walletId:'stale'}))
 assert.throws(()=>plan('u',link,[...mixed,{...signer,id:'other'}]))
 const full=[...mixed,...Array.from({length:47},(_,i)=>({...polygon,id:String(i),blockchain:'ETH'}))]
 assert.throws(()=>plan('u',link,full))
 assert.throws(()=>recover(full,'polygon',base))
 assert.throws(()=>align(base,full,'polygon'))
})

test('simulated Circle creation: lost response, pending approval, delayed inventory, then verify only',async()=>{
 const requests=new Map()
 const wallets=[base,polygon]
 let lost=true
 async function circle(request){
   if(!requests.has(request.idempotencyKey))requests.set(request.idempotencyKey,{challengeId:'mock-only'})
   if(lost){lost=false;throw Error('connection lost')}
   return requests.get(request.idempotencyKey)
 }
 async function step(){
   const next=plan('u',link,wallets)
   return next.state==='needsApproval'?circle(next.request):next
 }
 await assert.rejects(step(),/connection lost/)
 const challenge=await step()
 assert.deepEqual(challenge,{challengeId:'mock-only'})
 assert.deepEqual(await step(),challenge)
 assert.equal(recover(wallets,'polygon',base),polygon)
 wallets.push(signer)
 assert.deepEqual(await step(),{state:'verify',...prior})
 assert.equal(requests.size,1)
 assert.equal(recover(wallets,'polygon',base),polygon)
})

import {marketSetupRequest} from '../api/pocket/polymarket-setup.ts'
function fixture(){
 let record,proofs=0,issued=[],wallets=[base,polygon],status='PENDING'
 const challengeId='12345678-1234-4321-8123-123456789abc'
 const d={identity:async()=> 'u',link:async()=>link,inventory:async()=>wallets,
   approve:async proof=>proof==='valid'&&++proofs>0,read:async()=>record,
   save:async(_,update)=>record=update(record),
   create:async(_,body)=>{issued.push(body);return {challengeId}},
   status:async()=>({challenge:{id:challengeId,type:'CREATE_WALLET',status}})}
 async function call(create=false,proof='',extra={}){
   const res={setHeader(){},sendStatus:n=>n,status(n){this.code=n;return this},json(x){return this.code??x}}
   return marketSetupRequest({method:'POST',headers:{authorization:'Bearer fixture','x-pocket-payment-approval':proof},
     body:{action:create?'prepareMarketSigner':'inspectMarketSigner',userToken:'fake-session',...extra}},res,d)
 }
 return {d,call,issued,wallets,set:v=>status=v,get:()=>record,challengeId}
}
test('inspect cannot create, client overrides and missing approval fail, creation only returns a challenge',async()=>{
 const f=fixture()
 assert.deepEqual(await f.call(),{ok:true,state:'needsApproval'})
 assert.equal(await f.call(true),403)
 assert.equal(await f.call(true,'valid',{walletId:'other'}),400)
 assert.equal(f.issued.length,0)
 const challenge={ok:true,state:'approval',challengeId:f.challengeId}
 assert.deepEqual(await f.call(true,'valid'),challenge)
 assert.deepEqual(await f.call(true,'valid'),challenge)
 assert.equal(f.issued.length,1)
 assert.equal(f.issued[0].accountType,'EOA')
 assert.deepEqual(f.issued[0].blockchains,['MATIC'])
 f.set('COMPLETE')
 assert.deepEqual(await f.call(true,'valid'),{ok:true,state:'pending'})
 f.wallets.push(signer)
 assert.deepEqual(await f.call(),{ok:true,state:'created'})
 assert.deepEqual(f.get(),{baseId:base.id,attempt:0,...prior})
 f.wallets.pop()
 assert.equal(await f.call(true,'valid'),409)
 assert.equal(f.issued.length,1)
})
test('failed challenge needs fresh explicit approval, lost request keeps same key',async()=>{
 const f=fixture()
 const create=f.d.create
 f.d.create=async(t,b)=>{await create(t,b);throw Error('lost')}
 assert.equal(await f.call(true,'valid'),409)
 f.d.create=create
 await f.call(true,'valid')
 assert.deepEqual(f.issued[0],f.issued[1])
 f.set('EXPIRED')
 assert.equal((await f.call()).state,'needsApproval')
 assert.equal(await f.call(true),403)
 assert.equal(f.issued.length,2)
 assert.equal((await f.call(true,'valid')).state,'approval')
 assert.notEqual(f.issued[2].idempotencyKey,f.issued[0].idempotencyKey)
})
test('reject untracked signer, foreign user, mismatched challenge, and changed inventory',async()=>{
 const f=fixture()
 f.wallets.push(signer)
 assert.equal(await f.call(),409)
 f.wallets.pop()
 f.d.identity=async()=> 'v'
 assert.equal(await f.call(true,'valid'),409)
 f.d.identity=async()=> 'u'
 await f.call(true,'valid')
 f.d.status=async()=>({challenge:{id:f.challengeId,type:'SIGN_TYPEDDATA',status:'PENDING'}})
 assert.equal(await f.call(true,'valid'),409)
 assert.equal(f.issued.length,1)
})

test('deposit inspection requires verified owner and never issues another challenge',async()=>{
 const f=fixture()
 const inspect=()=>f.call(false,undefined,{includeDeposit:true})
 let calls=0
 const deposit={address:base.address,deployed:false}
 f.d.deposit=async owner=>{calls++;assert.equal(owner,prior.address);return deposit}
 assert.equal((await inspect()).state,'needsApproval')
 assert.equal(calls,0)
 await f.call(true,'valid')
 f.wallets.push(signer)
 assert.deepEqual(await inspect(),{ok:true,state:'created',signer:prior,deposit})
 assert.equal(calls,1)
 f.d.deposit=async()=>{throw Error('private failure')}
 assert.deepEqual(await inspect(),{ok:true,state:'created',signer:prior,deposit:null})
 f.wallets.pop()
 assert.equal(await inspect(),409)
 assert.equal(f.issued.length,1)
})

test('activation cannot create a signer or bypass Pocket approval',async()=>{
 const f=fixture()
 assert.equal(await f.call(true,'valid',{activateDeposit:true}),409)
 assert.equal(f.issued.length,0)
 await f.call(true,'valid')
 f.wallets.push(signer)
 await f.call()
 assert.equal(await f.call(true,'invalid',{activateDeposit:true}),403)
 assert.equal(await f.call(true,'valid',{activateDeposit:true,owner:'override'}),400)
 assert.equal(f.issued.length,1)
})

test('Account inspection is read-only, requires linked signer and verifies deployment',async()=>{
 const f=fixture(),inspect=extra=>f.call(false,'',{tradingSnapshot:'v2',...extra})
 assert.equal(await inspect({walletId:'arbitrary'}),400)
 assert.equal(await inspect({tradingSnapshot:'bad'}),400)
 assert.deepEqual(await inspect(),{ok:true,result:{state:'setup'}})
 f.d.read=async()=>({baseId:base.id,attempt:0,...prior})
 assert.equal(await inspect(),409)
 f.wallets.push(signer)
 let deployed=false,checks=0
 f.d.deposit=async owner=>{assert.equal(owner,signer.address);return {address:'0x'+'3'.repeat(40),deployed}}
 f.d.snapshot=async(w,p)=>{checks++;assert.deepEqual(w,{id:'u',...prior});assert.equal(p,'v2');return {state:'checked'}}
 assert.deepEqual(await inspect(),{ok:true,result:{state:'setup'}})
 assert.equal(checks,0)
 deployed=true
 assert.deepEqual(await inspect(),{ok:true,result:{state:'checked'}})
 assert.equal(checks,1)
 assert.equal(f.issued.length,0)
 assert.equal(f.get(),undefined)
})

test('order commands fail closed and only use the linked deployed wallet',async()=>{
 const f=fixture(),id='12345678-1234-4321-8123-123456789abc'
 const call=(marketOrder,proof='')=>f.call(false,proof,{marketOrder})
 const auth={action:'authorize',id}
 assert.equal(await call(auth,'valid'),403)
 f.d.orderPolicy=async()=>true
 assert.equal(await call(auth),403)
 assert.equal(await call({...auth,deposit:base.address},'valid'),400)
 assert.equal(await call({action:'submit',id,signature:'bad'}),400)
 assert.equal(await call({action:'review',input:{ticker:'PMBTC5M-1798366200',outcome:'Up',side:'BUY',shares:'10000000'}}),400)
 assert.deepEqual(await call(auth,'valid'),{ok:true,result:{state:'setup'}})
 f.d.read=async()=>({baseId:base.id,attempt:0,...prior})
 f.wallets.push(signer)
 const deposit='0x'+'3'.repeat(40)
 f.d.deposit=async()=>({address:deposit,deployed:true})
 f.d.orders=async(w,eligible,approve)=>{
  assert.deepEqual(w,{id:'u',...prior,deposit})
  return {authorize:async(intent,token)=>{
   assert.equal(intent,id)
   assert.equal(await eligible('BUY'),true)
   assert.equal(await approve(token,w.id),true)
   return {message:{contents:{salt:'1',timestamp:'123',signature:'never-return'}}}
  }}
 }
 assert.deepEqual(await call(auth,'valid'),{ok:true,result:{state:'sign',id,salt:'1',timestamp:'123'}})
})

test('origin refusal precedes authorization and preserves read and recovery access',async()=>{
 const f=fixture(),id='12345678-1234-4321-8123-123456789abc'
 f.d.orderPolicy=async()=>true
 f.d.originBlocked=async()=>true
 const call=marketOrder=>f.call(false,'valid',{marketOrder})
 assert.equal(await call({action:'authorize',id}),403)
 for(const action of ['status','cancel','permissionStatus','recover']){
  assert.deepEqual(await call(action==='recover'?{action}:{action,id}),{ok:true,result:{state:'setup'}})
 }
})
test('origin probe coalesces callers, retains denial on timeout and recovers',async()=>{
 const {createOriginCheck}=await import('../api/pocket/polymarket-origin.ts')
 let now=0,calls=0
 const probe=createOriginCheck(async(url,init)=>{
  assert.equal(url,'https://polymarket.com/api/geoblock')
  assert.equal(init.credentials,'omit')
  assert.equal(init.headers,undefined)
  if(++calls===2)throw Error()
  return Response.json({blocked:calls===1})
 },()=>now)
 assert.deepEqual(await Promise.all([probe(),probe()]),[true,true])
 assert.equal(await probe(),true)
 assert.equal(calls,1)
 now+=300001
 assert.equal(await probe(),true)
 now+=30001
 assert.equal(await probe(),false)
 assert.equal(calls,3)
})
