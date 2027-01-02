import assert from 'node:assert/strict'
process.env.CIRCLE_API_KEY='fixture-only'
delete process.env.DATABASE_URL
delete process.env.POSTGRES_URL
const refId='pocket-biz-'+'f'.repeat(32),idempotencyKey=crypto.randomUUID()
let requests=0
globalThis.fetch=async (url,init)=>{
 const path=new URL(url).pathname
 if(path==='/v1/w3s/user/wallets'){
  assert.equal(init.method,'POST')
  assert.deepEqual(JSON.parse(init.body),{accountType:'SCA',blockchains:['BASE'],metadata:[{name:'Pocket Business',refId}],idempotencyKey})
  requests++
  return Response.json({data:{challengeId:'fixture-challenge'}})
 }
 const wallet={id:'business',refId,blockchain:'BASE',custodyType:'ENDUSER',accountType:'SCA',state:'LIVE'}
 if(path==='/v1/w3s/wallets')return Response.json({data:{wallets:[wallet,{id:'personal'}]}})
 if(path==='/v1/w3s/wallets/business')return Response.json({data:{wallet}})
 throw Error('Unexpected request')
}
const m=await import('../api/circle-solana-email.ts')
assert.equal(await m.createBusinessWalletChallenge('test',refId,idempotencyKey),'fixture-challenge')
await assert.rejects(m.createBusinessWalletChallenge('test','not-business',idempotencyKey))
assert.equal(requests,1)
assert.deepEqual(await m.listCircleUserWallets('test','base'),[{id:'personal'}])
assert.equal(await m.readCircleUserWallet('test','base','business'),null)
assert.equal((await m.listCircleInventory('test','base')).length,2)
const {baseBusinessSetupPolicy}=await import('../api/developer-projects.ts')
const {proveDestination,businessRef}=await import('../api/business-base-destination.ts')
const refund='0x'+'1'.repeat(40),merchant='0x'+'2'.repeat(40)
const legacy={id:'fixture',ownerId:'owner',profileCountry:'NG',settlementStatus:'ready',settlementMode:'ngn',operationalStatus:'active',
 businessVerification:{status:'approved'},checkoutMode:'human',capabilities:['hosted_checkout'],networks:['base'],
 acceptedAssets:{base:['USDC','USDT']},recipients:{base:refund},refundAddress:refund}
const setup=await baseBusinessSetupPolicy('fixture',legacy)
assert.equal(setup.profile,'business_fixture')
for(const patch of [{businessVerification:{status:'submitted'}},{operationalStatus:'suspended'},{capabilities:['hosted_checkout','marketplace_payments']},{acceptedAssets:{base:['USDT']}},{businessPausedAt:'paused'}]){
 assert.equal(await baseBusinessSetupPolicy('fixture',{...legacy,...patch}),null)
}
const personal={chain:'base',privyUserId:'owner',circleWalletId:'personal',circleWalletAddress:refund}
const inventory=[{id:'personal',blockchain:'BASE',address:refund},{id:'business',address:merchant,blockchain:'BASE',state:'LIVE',custodyType:'ENDUSER',accountType:'SCA',refId:businessRef(setup)}]
assert.equal(proveDestination({...setup,recipient:merchant},personal,null,inventory).address,merchant)
assert.throws(()=>proveDestination({...setup,recipient:merchant,refundAddress:merchant},personal,null,inventory))
assert.throws(()=>proveDestination({...setup,recipient:merchant,profile:'other'},personal,null,inventory))
for(const action of ['readBusinessBaseWallet','prepareBusinessBaseWallet','enrollBusinessBaseWallet']){
 const res={setHeader(){},status(code){this.code=code;return this},json(){}}
 await m.default({method:'POST',body:{action,projectId:'unrelated',userToken:'test'}},res)
 assert.equal(res.code,403)
}
assert.equal(requests,1)
console.log('PASS mocked Circle setup, Personal isolation, project gate, legacy eligibility, refund and profile exclusion')
const {readBusinessGatewayBalance}=await import('../api/business-base-destination.ts')
const good={domain:6,depositor:merchant,balance:'0.000000'}
let payload
globalThis.fetch=async (url,init)=>{
 assert.equal(String(url),'https://gateway-api.circle.com/v1/balances')
 assert.deepEqual(JSON.parse(init.body),{token:'USDC',sources:[{domain:6,depositor:merchant}]})
 return Response.json(payload)
}
for(const balance of ['0','0.000000','10.012345']){
 payload={token:'USDC',balances:[{...good,balance}]}
 assert.equal(await readBusinessGatewayBalance(merchant),balance)
}
for(const balances of [[],[good,good],[{...good,depositor:refund}],[{...good,domain:26}],[{...good,balance:'-2'}],[{...good,balance:0}]]){
 payload={token:'USDC',balances}
 await assert.rejects(readBusinessGatewayBalance(merchant))
}
payload={token:'USDT',balances:[good]}
await assert.rejects(readBusinessGatewayBalance(merchant))
console.log('PASS scoped Gateway balance reads and invalid response rejection')
