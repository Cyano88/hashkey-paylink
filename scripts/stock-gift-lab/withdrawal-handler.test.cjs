const test=require('node:test'),assert=require('node:assert/strict'),es=require('esbuild')
test('review, revalidation, single issue, cancellation and owner isolation',async()=>{
 const mocks={
 'base-stock-registry':'export const stockStatus=async()=>"active"',
 'local-currency-profile':'export const verifiedPrivyUser=async r=>({userId:r.owner}),localCurrencyProfileRepository={getByPocketId:async id=>({pocketId:id,privyUserId:"recipient"})}',
 'privy-circle-link':'export const circleLinkKey=o=>o,readCircleLink=async id=>({privyUserId:id,chain:"base",purpose:"payment",circleBlockchain:"BASE",circleWalletId:id,circleWalletAddress:id==="recipient"?fixture.recipient:fixture.sender})',
 'render-durable-store':'export const readDurableJson=async k=>fixture.db[k],mutateDurableJson=async(k,fn)=>fixture.db[k]=fn(fixture.db[k])',
 'payment-security':'export const consumePocketPaymentApproval=async t=>t==="approved"',
 'payment-network-fees':'export const readNativeUsdcRate=async()=>200000000000n,nativeFeeToUsdcUnits=(n,r)=>{if(n!=="0.000001"||r!==200000000000n)throw Error();return fixture.cost??2000n}',
 'circle-solana-email':'export const ownedBatchEstimator=async()=>async()=> "0.000001",prepareCircleGasStationBatch=async()=>({gas:"0.000001",issue:async({idempotencyKey})=>{fixture.issued.push(idempotencyKey);if(fixture.failure)throw fixture.failure;return {challengeId:"challenge"}}}),readCircleEvmChallenge=async()=>fixture.proof||({status:"failed",notSubmitted:true})'
 }
 const result=await es.build({entryPoints:['api/pocket/base-stock-withdrawal.ts'],platform:'node',bundle:true,write:false,format:'cjs',packages:'external',plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/.*/},a=>{const k=a.path.split('/').at(-1).replace(/\.js$/,'');if(Object.hasOwn(mocks,k))return {path:k,namespace:'fixture'}})
 b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:mocks[a.path]}))
 }}]})
 const fixture={sender:'0x'+'1'.repeat(40),recipient:'0x'+'2'.repeat(40),db:{},issued:[],available:0n}
 const mod={exports:{}}
 const rpc={getChainId:async()=>8453,multicall:async()=>[100n,10n**18n,fixture.available],simulateContract:async()=>({result:true})}
 new Function('fixture','module','require','process',result.outputFiles[0].text)(fixture,mod,k=>k==='viem'?{...require(k),createPublicClient:()=>rpc}:require(k),{env:{POCKET_BASE_STOCK_SPONSORSHIP_VERIFIED:'true',POCKET_BASE_STOCK_WITHDRAWALS:'true',PRIVATE_RPC_URL:'http://localhost'}})
 const run=(body,owner='owner',approval='approved')=>mod.exports.default({owner,body,get:()=>approval},{setHeader(){},status(){return this},json:r=>r})
 const body={action:'review',symbol:'NVDAc',shareUnits:'100',address:fixture.recipient,pocketId:'lola',max:true}
 const review=await run(body)
 assert.equal(review.state,'review');assert.equal(review.fee,'0')
 const confirm={action:'confirm',id:review.id,userToken:'session'}
 assert.equal((await run(confirm,'other')).state,'unavailable')
 assert.equal((await run(confirm,'owner','wrong')).state,'unavailable')
 fixture.recipient='0x'+'3'.repeat(40)
 assert.equal((await run(confirm)).state,'unavailable')
 assert.equal(fixture.issued.length,0)
 fixture.recipient=body.address
 await Promise.all([run(confirm),run(confirm)])
 assert.deepEqual(fixture.issued,[review.id])
 fixture.proof={status:'awaiting_approval'}
 const checkOld=()=>run({...confirm,action:'check'})
 assert.equal((await checkOld()).awaitingApproval,true)
 const saved=Object.values(fixture.db)[0]
 saved.expires=Date.now()-1000
 const expired=saved.expires
 const retryCheck=()=>run({...confirm,action:'check',forReview:true})
 assert.equal((await checkOld()).expires,expired)
 assert.equal((await run(confirm)).state,'expired')
 fixture.proof={status:'pending'}
 assert.equal((await retryCheck()).expires,expired)
 fixture.proof={status:'awaiting_approval'}
 const restored=await retryCheck()
 assert.equal(restored.awaitingApproval,true)
 assert.equal(restored.challengeId,undefined)
 assert.ok(restored.expires>Date.now())
 assert.equal(restored.id,review.id)
 assert.equal((await run(confirm,'owner','invalid')).challengeId,undefined)
 assert.equal((await run(confirm)).challengeId,'challenge')
 assert.deepEqual(fixture.issued,[review.id])
 fixture.proof={status:'pending'}
 assert.equal((await run(confirm)).challengeId,undefined)
 fixture.proof={status:'awaiting_approval'}
 const otherAddress=await run({...body,pocketId:undefined,address:'0x'+'3'.repeat(40),userToken:'session'}).catch(()=>null)
 assert.equal(otherAddress.state,'insufficient-usdc')
 fixture.available=2000n
 const different=await run({...body,pocketId:undefined,address:'0x'+'3'.repeat(40),shareUnits:'50',max:false,userToken:'session'})
 assert.equal(different.state,'review')
 assert.equal(different.fee,'2000')
 assert.notEqual(different.id,review.id)
 assert.equal((await run({...body,shareUnits:'50',max:false})).state,'review')
 assert.equal((await run(body)).id,review.id)
 fixture.proof={status:'pending'}
 assert.equal((await checkOld()).awaitingApproval,undefined)
 assert.equal((await checkOld()).state,'approval')
 fixture.proof=undefined
 fixture.available=0n
 assert.equal((await checkOld()).state,'failed')
 assert.equal((await run({...confirm,action:'check',id:different.id})).state,'review')
 assert.equal((await run(confirm)).state,'failed')
 assert.deepEqual(fixture.issued,[review.id])
 assert.ok(!JSON.stringify(fixture.db).includes('session'))
 const external={...body,pocketId:undefined,userToken:'session',fee:'0',feeRecipient:fixture.recipient}
 assert.equal((await run(external)).state,'insufficient-usdc')
 fixture.available=1999n
 assert.equal((await run(external)).state,'insufficient-usdc')
 fixture.available=2000n
 const paid=await run(external)
 assert.equal(paid.state,'review');assert.equal(paid.fee,'2000')
 fixture.available=0n
 assert.equal((await run({...confirm,id:paid.id})).state,'insufficient-usdc')
 assert.equal(fixture.issued.length,1)
 fixture.available=2000n
 assert.equal((await run({...confirm,id:paid.id})).state,'approval')
 assert.deepEqual(fixture.issued,[review.id,paid.id])
 await run({...confirm,id:paid.id,action:'check'})
 const capped=await run(body)
 fixture.cost=2000001n
 assert.equal((await run({...confirm,id:capped.id})).state,'failed')
 assert.equal(fixture.issued.length,2)
 fixture.cost=2000n
 const rejected=await run(body)
 fixture.failure={status:403,body:{code:123}}
 assert.equal((await run({...confirm,id:rejected.id})).state,'failed')
 const retry=await run(body)
 assert.equal(retry.state,'review')
 fixture.failure={status:504}
 await run({...confirm,id:retry.id})
 const pending=await run(body)
 assert.equal(pending.id,retry.id)
 assert.equal(pending.state,'issuing')
 assert.equal(fixture.issued.length,4)
 assert.ok(!JSON.stringify(fixture.db).includes('session'))
})
