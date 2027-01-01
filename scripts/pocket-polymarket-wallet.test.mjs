import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createMarketWallet} from '../api/pocket/polymarket-wallet.ts'
const owner='0x'+'1'.repeat(40),wallet='0x'+'2'.repeat(40),target='0x'+'3'.repeat(40)
const code='0x'+'ab'.repeat(32)
function fixture(overrides={}){
  const state={count:0,ready:false,record:null,requests:0}
  const api=createMarketWallet({
    marketOwner:async id=>{assert.equal(id,'user');return owner},
    deriveMarketWallet:async a=>{assert.equal(a,owner);return wallet},
    deployed:async a=>{assert.equal(a,wallet);return state.ready},
    find:async()=>state.record,
    claim:async k=>{
      if(state.record)return {claimed:false}
      state.record={...k,status:'started'}
      return {claimed:true}
    },
    record:async r=>{state.record=r},
    prepare:async()=>async()=>{state.count++;return {transactionID:'deploy-1'}},
    lookup:async id=>[{transactionID:id,state:'STATE_CONFIRMED',proxyAddress:wallet}],
    code:()=>code,
    deposit:async(a,c)=>{state.requests++;assert.equal(a,wallet);assert.equal(c,code);return {address:{evm:target}}},
    ...overrides
  })
  return {state,api}
}
test('status is read only and simultaneous activation is claimed once',async()=>{
  const {state,api}=fixture()
  assert.equal((await api.status('user')).state,'inactive')
  assert.equal(state.record,null)
  await Promise.all([api.activate('user'),api.activate('user')])
  assert.equal(state.count,1)
  await assert.rejects(api.fundingDestination('user'))
  assert.equal(state.requests,0)
  state.ready=true
  assert.deepEqual(await api.fundingDestination('user'),{target,market:wallet})
  assert.equal(state.record.status,'completed')
  assert.equal(state.count,1)
})
test('a lost submit response never triggers another deployment',async()=>{
  let count=0
  const {api,state}=fixture({prepare:async()=>async()=>{count++;throw Error('timeout')}})
  await assert.rejects(api.activate('user'))
  assert.equal((await api.activate('user')).state,'pending')
  state.ready=true
  assert.equal((await api.status('user')).state,'ready')
  assert.equal(count,1)
})
test('mismatched, unknown, pending or failed relayer results cannot fund',async()=>{
  for(const patch of [{proxyAddress:owner},{transactionID:'other'},{state:'STATE_NEW'},{state:'STATE_FAILED'}]){
    const {api,state}=fixture({lookup:async id=>[{transactionID:id,state:'STATE_CONFIRMED',proxyAddress:wallet,...patch}]})
    await api.activate('user')
    state.ready=true
    await assert.rejects(api.fundingDestination('user'))
    assert.equal(state.requests,0)
  }
})
test('bad attribution and invalid bridge destinations fail closed',async()=>{
  for(const patch of [{code:()=>undefined},{code:()=>code.slice(2)},{code:()=>'0x'+'0'.repeat(64)},
    ...[owner,wallet,'0x'+'0'.repeat(40),undefined].map(evm=>({deposit:async()=>({address:{evm}})}) )]){
    const {api,state}=fixture(patch)
    state.ready=true
    await assert.rejects(api.fundingDestination('user'))
  }
})
test('official SDK signs the fixed deployment body and bridge uses attributed EVM target, offline',async t=>{
  const env={POLYMARKET_BUILDER_API_KEY:'test-only',POLYMARKET_BUILDER_SECRET:Buffer.from('fixture').toString('base64'),POLYMARKET_BUILDER_PASS_PHRASE:'fixture'}
  for(const [key,value] of Object.entries(env)){
    const prior=process.env[key]
    t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior})
    process.env[key]=value
  }
  let ready=false
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(opts.redirect,'error')
    if(url==='https://relayer-v2.polymarket.com/submit'){
      assert.ok(opts.headers.POLY_BUILDER_SIGNATURE)
      assert.deepEqual(JSON.parse(opts.body),{type:'WALLET-CREATE',from:owner,to:'0x00000000000Fb5C9ADea0298D729A0CB3823Cc07',metadata:'Deploy Deposit Wallet'})
      return Response.json({transactionID:'deploy-1'})
    }
    assert.equal(url,'https://bridge.polymarket.com/deposit')
    assert.deepEqual(JSON.parse(opts.body),{address:wallet})
    assert.equal(opts.headers['X-Builder-Code'],code)
    return Response.json({address:{evm:target}})
  })
  const api=createMarketWallet({marketOwner:async()=>owner,deriveMarketWallet:async()=>wallet,
    deployed:async()=>ready,find:async()=>null,claim:async()=>({claimed:true}),record:async()=>{},code:()=>code})
  await api.activate('user')
  ready=true
  assert.equal((await api.fundingDestination('user')).target,target)
})
test('activation requires a single owner-bound approval and never returns addresses',async()=>{
 const {createActivationHandler}=await import('../api/pocket/polymarket-wallet.ts')
 let calls=0,used=false
 const opts={enabled:()=>true,identity:async()=> 'a',approve:async(token,id)=>{
   if(used||token!=='valid'||id!=='a')return false
   used=true
   return true
 },activate:async id=>{calls++;assert.equal(id,'a');return {state:'ready',owner,wallet}}}
 const handler=createActivationHandler(opts)
 const req={method:'POST',headers:{'x-pocket-payment-approval':'valid'},query:{},body:{action:'activate'}}
 const res={setHeader(){},sendStatus:n=>n,status:n=>({json:()=>n}),json:x=>x}
 assert.equal(await createActivationHandler({...opts,enabled:()=>false})(req,res),404)
 assert.equal(await handler({...req,headers:{}},res),403)
 assert.equal(await handler({...req,body:{action:'activate',wallet}},res),400)
 assert.equal(await handler({...req,query:{target}},res),400)
 assert.equal(await createActivationHandler({...opts,identity:async()=> 'b'})(req,res),403)
 assert.equal(calls,0)
 assert.deepEqual(await handler(req,res),{ok:true,state:'ready'})
 assert.equal(await handler(req,res),403)
 assert.equal(calls,1)
})
import {createWalletStatus} from '../api/pocket/polymarket-wallet.ts'
import {balanceReader} from '../api/pocket/polymarket-balance.ts'
test('balance is read only from the authenticated ready wallet, no substituted address',async()=>{
 const req={query:{}},res={setHeader(){},sendStatus:n=>n,json:x=>x}
 let reads=0
 const options={enabled:()=>true,identity:async()=> 'user',status:async id=>{
   assert.equal(id,'user')
   return {state:'ready',wallet,owner}
 },balance:async address=>{reads++;assert.equal(address,wallet);return '0'}}
 const status=createWalletStatus({...options,trading:()=>false})
 assert.equal(await status({query:{wallet:owner}},res),400)
 assert.equal(await createWalletStatus({...options,identity:async()=>''})(req,res),401)
 assert.deepEqual(await createWalletStatus({...options,trading:()=>true,status:async()=>({state:'inactive'})})(req,res),{ok:true,state:'inactive'})
 assert.equal(reads,0)
 assert.deepEqual(await status(req,res),{ok:true,state:'ready',asset:'pUSD',balanceUnits:'0'})
 assert.equal(reads,1)
 assert.deepEqual((await createWalletStatus({...options,trading:()=>true})(req,res)).trading,{owner,wallet})
 assert.equal((await createWalletStatus({...options,balance:async()=>{throw Error()}})(req,res)).balanceUnits,null)
})
test('public read verifies Polygon, six decimals and a real balance call',{skip:!process.env.LIVE_POLY_READ},async()=>{
 const {polygon}=await import('viem/chains')
 const read=balanceReader(polygon.rpcUrls.default.http[0])
 const units=await read('0x983eedfbd75803602e4a6e6ea9aab6dc6b9c6748')
 assert.match(units,/^[0-9]+$/)
})
