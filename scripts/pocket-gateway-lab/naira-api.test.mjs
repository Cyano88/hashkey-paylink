import {createHash} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'

test('Personal NGN route verifies ownership, retries safely and requires a separate credit review',async t=>{
 const {PGlite}=await import(process.env.POCKET_PGLITE)
 const db=new PGlite()
 const allow=owner=>process.env.POCKET_NAIRA_OWNER_SHA256=createHash('sha256').update(owner).digest('hex')
 allow('me')
 t.after(()=>db.close())
 const wallet='0x'+'1'.repeat(40),hash='0x'+'2'.repeat(64)
 const log={logIndex:1,address:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef','0x'+'0'.repeat(64),'0x'+'0'.repeat(24)+wallet.slice(2)],data:'0x'+(9950000).toString(16).padStart(64,'0')}
 let order,count=0,lookups=0
 const mocks={
  bankEnabled:()=>true,isPaycrestConfigured:()=>true,
  verifyBankUser:async req=>{if(!req.owner)throw {status:401};return {userId:req.owner}},
  requirePocketBasicKyc:async owner=>({country:owner==='blocked'?'KE':'NG',level:'basic',reference:'verified',legalName:'Sample Person'}),
  storedNairaPayer:async owner=>({owner,verificationReference:'verified',type:'nationalID',number:'00000000000',fullName:'Sample Person',birthDate:'1990-01-01'}),
  bankGatewayRuntime:()=>({clients:{base:{getChainId:async()=>8453,getTransactionReceipt:async()=>({transactionHash:hash,status:'success',logs:[log]})}}}),
  nairaFundingWallet:async()=>wallet,getPaycrestOnrampRate:async()=>1500,listPaycrestInstitutions:async()=>[{code:'test',name:'Bank'}],
  verifyPaycrestAccount:async b=>b.accountIdentifier==='1111111111'?'Someone Else':b.accountIdentifier==='2222222222'?'':'Sample Person',
  findRecentPersonalOrder:async ref=>{lookups++;return order.reference===ref?order:null},
  readPaycrestOrderSnapshot:async()=>order,
  submitPersonalNairaOrder:async payload=>{
   count++
   order={...payload,id:'order-test-'+count,amount:'9.95',status:'initiated',providerAccount:{currency:'NGN',amountToTransfer:'15000',payerAmount:'15100',validUntil:'2099-01-01T00:00:00Z',institution:'Sample',accountName:'Sample',accountIdentifier:'0000000000'}}
   return order
  },
  queryDurablePostgres:async(sql,args)=>{const r=await db.query(sql,args);return {...r,rowCount:r.affectedRows||r.rows.length}}
 }
 const pushes=[]
 let submitted=0,verified=false
 const arc='0x'+'3'.repeat(40)
 Object.assign(mocks,{
  sealRefundBank:(o,v,bank,account)=>({bank,account}),openRefundBank:(o,v,box)=>box,
  settlement:wallet,verifyFundingWallet:async()=>true,circleLinkKey:()=>'',readCircleLink:async()=>({privyUserId:'me',chain:'arc',purpose:'payment',circleBlockchain:'ARC',circleWalletAddress:arc,circleWalletId:'recipient'}),
  quoteNaira:async route=>({...route,providerFee:'22000'}),
  submitNaira:async batch=>{assert.equal(batch.credit,'9950000');submitted++;throw Error('timeout after provider accepted')},
  resolveNairaTx:async()=>hash,verifyNairaCredit:async()=>verified?'0x'+'4'.repeat(64):null,
  sendPocketPush:async(owner,key,notice)=>{pushes.push([owner,key,notice.title]);return true}
 })
 const bundle=await build({stdin:{contents:"export * from './api/pocket/naira-api.ts';export {reconcileExpiredNaira,nairaHistory} from './api/pocket/naira-orders.ts';export {recoverNaira,settle} from './api/pocket/naira-settlement.ts'",resolveDir:resolve('.') },platform:'node',format:'cjs',bundle:true,packages:'external',write:false,plugins:[{name:'test',setup(b){
  b.onResolve({filter:/\/(bank-auth|naira-identity|kyc-level|kyc-v3|paycrest-pos|gateway-review|push-devices|naira-circle|privy-circle-link|render-durable-store)\.js$/},a=>({external:true,path:'mock'}))
 }}]})
 const local=createRequire(resolve('package.json')),mod={exports:{}}
 new Function('module','require',bundle.outputFiles[0].text)(mod,x=>x==='mock'?mocks:local(x))
 const request=async(owner,action,body={})=>{
  let status=200
  return mod.exports.personalNairaApi({owner,body:{action,...body}},{setHeader(){},status(n){status=n;return this},json(data){return {status,...data}}})
 }
 assert.equal((await request(null,'open')).status,401)
 assert.equal((await request('blocked','open')).status,404)
 allow('blocked')
 assert.equal((await request('blocked','open')).status,403)
 allow('me')
 assert.equal((await request('other','available')).status,404)
 assert.equal((await request('me','available')).available,true)
 assert.equal((await request('me','open')).state,'entry')
 const input={bank:'test',account:'0000000000',amount:'15000',wallet:'not-trusted'}
 assert.equal((await request('me','create',{...input,amount:'1499'})).code,'minimum')
 for(const [account,code] of [['1111111111','name'],['2222222222','bank']]){
  const invalid=await request('me','create',{...input,account})
  assert.deepEqual(invalid,{status:400,code})
  assert.equal(count,0)
  assert.equal((await request('me','status')).state,'idle')
 }
 const first=await request('me','create',input)
 assert.equal(first.details?.payerAmount,'15100')
 assert.equal(order.destination.recipient.address,wallet)
 assert.deepEqual(await request('me','create',input),first)
 assert.equal(count,1)
 order.providerAccount.accountIdentifier='1111111111'
 assert.equal((await request('me','status')).state,'checking')
 order.providerAccount.accountIdentifier='0000000000'
 await db.query("UPDATE pocket_personal_ngn_orders SET state='creating',provider_id=null,details=null")
 assert.equal((await request('me','status')).state,'checking')
 assert.equal(lookups,0)
 await db.query("UPDATE pocket_personal_ngn_orders SET updated_at=now()-interval '30 seconds'")
 assert.deepEqual(await request('me','create',input),first)
 assert.equal(lookups,1)
 assert.equal(count,1)
 assert.equal((await request('other','status')).status,404)
 const expiry=order.providerAccount.validUntil
 order.providerAccount.validUntil='2020-01-01T00:00:00Z'
 order.amountPaid='0'
 for(const action of ['status','open','create'])assert.deepEqual(await request('me',action,input),{status:200,state:'checking',expired:true})
 assert.equal(count,1)
 order.amountPaid='1'
 assert.equal((await request('me','status')).details,undefined)
 order.providerAccount.validUntil=expiry
 assert.equal((await request('me','status')).state,'checking')
 await db.query("UPDATE pocket_personal_ngn_orders SET details=jsonb_set(details::jsonb,'{expiresAt}',to_jsonb('2020-01-01T00:00:00Z'::text))")
 order.status='settled';order.txHash=hash
 const result=await request('me','status')
 assert.equal(result.state,'ready_for_review')
 assert.equal(result.amount,'9.95')
 await db.query('CREATE TABLE pocket_gateway_deposit_v1(id text,owner text,minimum_source text,state text)')
 assert.equal((await request('me','create',input)).reference,result.reference)
 assert.equal(count,1)
 await db.query("INSERT INTO pocket_gateway_deposit_v1 VALUES('id','me',$1,'completed')",['ngn:'+result.reference])
 assert.equal((await request('me','status')).state,'completed')
 assert.equal((await request('me','open')).state,'entry')
 assert.equal((await request('me','status')).state,'completed')
 await db.query("UPDATE pocket_personal_ngn_orders SET state='awaiting',proof=null,delivery=null")
 order.status='expired';order.txHash='';order.amountPaid='1'
 assert.equal((await request('me','status')).state,'checking')
 const sweep=()=>mod.exports.reconcileExpiredNaira(mocks.bankGatewayRuntime().clients.base)
 await db.query("UPDATE pocket_personal_ngn_orders SET updated_at=now()-interval '7 hours'")
 assert.equal(await sweep(),1)
 assert.equal(await sweep(),0)
 assert.equal((await request('me','status')).state,'checking')
 order.amountPaid='0.00'
 await db.query("UPDATE pocket_personal_ngn_orders SET updated_at=now()-interval '7 hours'")
 assert.equal(await sweep(),1)
 assert.equal((await db.query('SELECT state FROM pocket_personal_ngn_orders')).rows[0].state,'unpaid')
 assert.equal((await request('me','status')).state,'unpaid')
 assert.equal((await request('me','open')).state,'entry')
 assert.equal(count,1)

 process.env.POCKET_NAIRA_AUTO='true'
 process.env.POCKET_NAIRA_SPONSOR_MAX_MICRO_USDC='30000'
 await db.query('TRUNCATE pocket_personal_ngn_orders')
 await db.query('INSERT INTO pocket_ngn_sponsor VALUES(1,90000)')
 const modern={setupVersion:1}
 assert.equal((await request('me','open',modern)).linked,false)
 assert.equal((await request('me','lookup',{...input,account:'1111111111'})).code,'name')
 assert.equal((await request('me','link',{...input,account:'1111111111'})).code,'name')
 assert.equal((await request('me','lookup',input)).accountName,'Sample Person')
 assert.equal((await request('me','link',input)).state,'linked')
 assert.equal((await request('me','link',input)).code,'linked')
 const returning=await request('me','open',modern)
 assert.equal(returning.linked,true)
 assert.ok(!JSON.stringify(returning).includes(input.account))
 const auto=await request('me','create',{...modern,amount:input.amount,bank:'fake',account:'1111111111'})
 assert.equal(order.source.refundAccount.accountIdentifier,input.account)
 assert.ok(auto.reference)
 order.status='pending';order.amountPaid='1'
 const status=()=>request('me','status',{reference:auto.reference})
 assert.equal((await status()).state,'processing')
 assert.equal((await request('me','follow',{reference:auto.reference})).state,'processing')
 assert.equal((await mod.exports.nairaHistory('me')).length,1)
 order.status='settled';order.txHash=hash
 assert.equal((await status()).state,'processing')
 async function waitFor(ok){for(let i=0;i<100&&!ok();i++)await new Promise(r=>setTimeout(r,10));assert.ok(ok())}
 await waitFor(()=>submitted===1)
 assert.equal(pushes.length,0)
 await db.query('UPDATE pocket_personal_ngn_orders SET next_check=null')
 await mod.exports.recoverNaira()
 assert.equal((await status()).state,'processing')
 verified=true
 await db.query('UPDATE pocket_personal_ngn_orders SET next_check=null')
 await Promise.all([mod.exports.recoverNaira(),mod.exports.settle(auto.reference)])
 await waitFor(()=>pushes.length===1)
 assert.equal((await status()).state,'completed')
 assert.equal((await request('me','follow',{reference:auto.reference})).state,'completed')
 assert.equal(submitted,1)
 assert.equal((await db.query('SELECT remaining FROM pocket_ngn_sponsor')).rows[0].remaining,68000)
 assert.deepEqual((await mod.exports.nairaHistory('me')).map(x=>x.activityLabel),['Cash added'])
 assert.equal((await mod.exports.nairaHistory('other')).length,0)
 for(const [state,label] of [['refunded','Deposit refunded'],['failed','Deposit failed']]){
   const second=await request('me','create',input)
   order.status=state;order.amountPaid=state==='refunded'?'15000':'0'
   const result=await request('me','status',{reference:second.reference})
   assert.equal(result.state,state)
   assert.equal((await mod.exports.nairaHistory('me'))[0].activityLabel,label)
 }
 await waitFor(()=>pushes.length===3)
 await mod.exports.recoverNaira()
 assert.deepEqual(pushes.map(p=>p[2]),['Cash added','Deposit refunded','Deposit failed'])
 assert.equal(submitted,1)
})
