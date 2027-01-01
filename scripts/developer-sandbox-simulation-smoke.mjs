import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {createDeveloperSandboxHandler} from '../api/developer-sandbox.ts'
import {productionCapabilities} from '../src/lib/developerAccess.ts'
import {SANDBOX_ASSETS} from '../src/lib/developerSandbox.ts'
const stores=new Map();let owner='owner-a'
const handler=createDeveloperSandboxHandler(async()=>({userId:owner}),{read:async k=>structuredClone(stores.get(k)),mutate:async(k,fn)=>{const next=fn(structuredClone(stores.get(k)));stores.set(k,next);return next},now:()=>new Date('2026-10-30T15:00:00Z')})
async function call(body,headers={},query={}){const res={statusCode:200,status(n){this.statusCode=n;return this},json(v){this.body=v;return this}};await handler({method:body?'POST':'GET',body,headers,query},res);return res}
assert.equal((await call()).body.payments.length,0)
const key=(await call({action:'create-key'})).body.apiKey
const headers={'x-api-key':key,'idempotency-key':'test-order-1'}
const body={action:'create-checkout',amount:'1.50',network:'base',asset:'USDC',title:'Test order',reference:'order-1'}
const created=await call(body,headers);assert.equal(created.statusCode,201);const id=created.body.checkout.id
const retired={...created.body.checkout,id:'test_chk_archived',network:'xlayer',asset:'USDT',status:'paid'}
stores.values().next().value.payments.unshift(retired)
assert.deepEqual((await call()).body.payments.map(p=>p.id),[id])
assert.equal((await call({action:'webhook-fixture',id:retired.id})).statusCode,409)
assert.equal((await call(undefined,{}, {id:retired.id})).body.checkout.network,'xlayer')
assert.equal((await call(body,headers)).body.checkout.id,id)
assert.equal((await call({...body,amount:'2'},headers)).statusCode,409)
assert.equal((await call({...body,amount:'NaN'},{...headers,'idempotency-key':'bad-number'})).statusCode,400)
assert.equal((await call({...body,network:'base',asset:'OKB'},{...headers,'idempotency-key':'bad-asset'})).statusCode,400)
assert.equal((await call(undefined,headers,{id})).body.checkout.environment,'test')
owner='owner-b';assert.equal((await call()).body.payments.length,0)
assert.equal((await call(undefined,{}, {id})).statusCode,404);owner='owner-a'
for(const status of ['processing','paid','paid'])assert.equal((await call({action:'simulate',id,status},headers)).statusCode,200)
assert.equal((await call({action:'simulate',id,status:'failed'},headers)).statusCode,409)
const fixture=(await call({action:'webhook-fixture',id},headers)).body.fixture
const timestamp=fixture.headers['x-hashpaylink-signature'].match(/t=(\d+)/)[1]
assert.ok(fixture.headers['x-hashpaylink-signature'].endsWith(createHmac('sha256',fixture.signingSecret).update(timestamp+'.'+fixture.payload).digest('hex')))
assert.equal(JSON.parse(fixture.payload).data.simulated,true)
let n=0;for(const [network,assets] of Object.entries(SANDBOX_ASSETS))for(const asset of assets){assert.equal((await call({...body,network,asset},{...headers,'idempotency-key':'supported-'+(++n)})).statusCode,201)}
assert.equal(n,5)
for(const network of ['bsc','xlayer','arbitrum','polygon','ethereum'])assert.equal((await call({...body,network},headers)).statusCode,400)
for(const credential of ['hpl_live_fake','hpl_app_fake','hpl_cli_fake','hpl_xpay_fake','hpl_payout_fake','hpl_test_fake'])assert.ok([401,403].includes((await call(undefined,{'x-api-key':credential})).statusCode))
for(const environment of ['live','sandbox',null,['test']])assert.equal((await call({...body,environment},headers)).statusCode,400)
assert.equal((await call({action:'create-key'},headers)).statusCode,403)
const keyId=(await call()).body.keys[0].id
assert.equal((await call({action:'revoke-key',keyId})).statusCode,200)
assert.equal((await call(undefined,headers)).statusCode,401)
assert.ok([...stores.keys()].every(k=>k.startsWith('hashpaylink:developer-sandbox:v1:')))
const project={checkoutMode:'human',settlementMode:'usdc',businessVerification:{required:true,status:'not_started'},capabilities:['hosted_checkout','polymarket_funding','swap_xlayer']}
assert.deepEqual(productionCapabilities(project),['hosted_checkout'])
assert.deepEqual(productionCapabilities({...project,settlementMode:'ngn'}),[])
assert.deepEqual(productionCapabilities({...project,settlementMode:'ugx',accountType:'individual'}),[])
assert.deepEqual(productionCapabilities({...project,settlementMode:'ngn',accountType:'individual',personalKycVerified:true}),['hosted_checkout'])
assert.deepEqual(productionCapabilities({...project,settlementMode:'ugx',accountType:'business',businessVerification:{required:false,status:'not_started'}}),[])
assert.deepEqual(productionCapabilities({...project,settlementMode:'ngn',businessVerification:{required:true,status:'approved'}}),['hosted_checkout'])
for(const override of [{operationalStatus:'suspended'},{removal:{}},{businessVerification:{required:true,status:'rejected'}},{checkoutMode:'agentic'}])assert.deepEqual(productionCapabilities({...project,...override}),[])
console.log('Sandbox: 5 active stablecoin routes, owner/key isolation, revocation, idempotency, terminal outcomes, signatures and production capability gates passed. No provider calls.')

const retainedKey=(await call({action:'create-key'})).body.apiKey
for(let i=0;i<55;i++){
 const rotating=(await call({action:'create-key'})).body.apiKey
 const row=(await call()).body.keys.find(k=>k.prefix.endsWith(rotating.slice(-6)))
 assert.equal((await call({action:'revoke-key',keyId:row.id})).statusCode,200)
}
assert.equal((await call(undefined,{'x-api-key':retainedKey})).statusCode,200)
assert.equal((await call(undefined,{'x-api-key':retainedKey,authorization:'Bearer hpl_payout_fake'})).statusCode,403)

for(const channel of ['xpay','link','api','marketplace']){
 const h={'x-api-key':retainedKey,'idempotency-key':'business-'+channel}
 const input={...body,amount:'10',channel,commissionBps:channel==='marketplace'?250:0}
 const start=await call(input,h)
 assert.equal(start.statusCode,201,JSON.stringify(start.body))
 const {id,business}=start.body.checkout
 assert.equal(business.fee,'0.1')
 assert.equal(business.total,'10.1')
 assert.equal((await call({action:'release',id},h)).statusCode,409)
 const paid=await call({action:'simulate',id,status:'paid'},h)
 const values=channel==='marketplace'?['9.75','0.25']:['10']
 assert.deepEqual(paid.body.checkout.business.balances.map(b=>b.pending),values)
 for(const action of ['release','release','simulate']){
  const res=await call({action,id,status:'paid'},h)
  assert.deepEqual(res.body.checkout.business.balances.map(b=>b.available),values)
 }
 assert.equal((await call(input,h)).body.checkout.business.stage,'available')
 const payout=status=>call({action:'simulate-withdrawal',id,status},h)
 assert.equal((await payout('settled')).statusCode,409)
 for(const status of ['reserved','reserved']){
  const held=(await payout(status)).body.checkout.business
  assert.equal(held.balances[0].available,'0')
  assert.equal(held.balances[0].reserved,values[0])
 }
 const result=channel==='marketplace'?'failed':'settled'
 for(const status of [result,result]){
  const after=(await payout(status)).body.checkout.business
  assert.equal(after.balances[0].reserved,'0')
  assert.equal(after.balances[0].available,result==='failed'?'9.75':'0')
  assert.equal(after.balances[0].paid,result==='failed'?'0':'10')
  if(channel==='marketplace')assert.equal(after.balances[1].available,'0.25')
 }
 assert.equal((await payout('reserved')).statusCode,409)
 assert.equal((await payout(result==='failed'?'settled':'failed')).statusCode,409)
 assert.equal((await call({...input,network:'solana'},h)).statusCode,400)
 assert.equal((await call({...input,commissionBps:10000},h)).statusCode,400)
}
console.log('PASS isolated Business fees, allocation, release and duplicate callbacks')
