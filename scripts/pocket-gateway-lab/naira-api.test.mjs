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
   order={...payload,id:'order-test',amount:'9.95',status:'initiated',providerAccount:{currency:'NGN',amountToTransfer:'15000',payerAmount:'15100',validUntil:'2099-01-01T00:00:00Z',institution:'Sample',accountName:'Sample',accountIdentifier:'0000000000'}}
   return order
  },
  queryDurablePostgres:async(sql,args)=>{const r=await db.query(sql,args);return {...r,rowCount:r.affectedRows||r.rows.length}}
 }
 const bundle=await build({entryPoints:['api/pocket/naira-api.ts'],platform:'node',format:'cjs',bundle:true,packages:'external',write:false,plugins:[{name:'test',setup(b){
  b.onResolve({filter:/\/(bank-auth|naira-identity|kyc-level|kyc-v3|paycrest-pos|gateway-review|render-durable-store)\.js$/},a=>({external:true,path:'mock'}))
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
})
