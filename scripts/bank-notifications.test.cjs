const {test}=require('node:test'),assert=require('node:assert/strict'),{readFileSync}=require('node:fs')
const {transformSync}=require('esbuild'),{EventEmitter}=require('node:events')
function load(file,mocks={},globals={},extra=''){
 const code=transformSync(readFileSync(file,'utf8')+extra,{loader:'ts',format:'cjs'}).code
 const mod={exports:{}}
 new Function('require','module','exports',...Object.keys(globals),code)(id=>mocks[id]||{},mod,mod.exports,...Object.values(globals))
 return mod.exports
}
const notices=load('src/pocket/lib/pocketMoneyNotification.ts',{'./pocketPurchaseKind':load('src/pocket/lib/pocketPurchaseKind.ts')})
const history=load('api/pocket/gateway-bank-history.ts',{'viem':require('viem')})
const now=Date.now(),owner='fixture',hash='0x'+'a'.repeat(64)
const row={source:'bank-withdraw',amountNgn:'1000.00',fiatCurrency:'NGN',bankName:'Sample',accountName:'Recipient',txHash:hash,amount:'0.71',direction:'out',bankSettlementStatus:'settled',ts:now-60000,statusUpdatedAt:now-5000,bankOrderId:'provider/fixture',providerReference:'order',eventId:'activity'}
const notice=notices.pocketMoneyNotification(row)
test('four bank corridors and exact receipt link',()=>{
 for(const [currency,label] of Object.entries({NGN:'\u20a61,000',KES:'KSh 1,000',UGX:'USh 1,000',TZS:'TSh 1,000'})){
  const n=notices.pocketMoneyNotification({...row,fiatCurrency:currency})
  assert.ok(n.body.includes(label));assert.equal(n.title,'Bank transfer successful')
  assert.equal(n.path,'/activity?receipt=provider%2Ffixture')
 }
})
test('no false bank notifications, including after funding or expiry',()=>{
 for(const state of ['initiated','pending','validated','fulfilled','expired','failed','cancelled','rejected','reverted','settling'])
  assert.equal(notices.pocketMoneyNotification({...row,bankSettlementStatus:state}),null)
 for(const invalid of [{txHash:''},{fundingOnly:true},{fundingParent:'bank'},{amountNgn:'0'},{amountNgn:'-1'},{fiatCurrency:'XYZ'}])
  assert.equal(notices.pocketMoneyNotification({...row,...invalid}),null)
 assert.equal(notices.pocketMoneyNotification({...row,bankSettlementStatus:'refunded'}).title,'Refund completed')
})
function env(overrides={}){
 let store,lock=Promise.resolve()
 const sends=[],apple=[],fail=new Set()
 const durable={readDurableJson:async()=>structuredClone(store),mutateDurableJson:(_,update)=>lock=lock.then(async()=>{store=await update(structuredClone(store));return structuredClone(store)})}
 const http={connect(){const c=new EventEmitter();c.close=c.setTimeout=()=>{}
  c.request=headers=>{apple.push(headers);const r=new EventEmitter();r.setEncoding=()=>r;r.end=()=>{r.emit('response',{':status':200});r.emit('end')};return r};return c}}
 const signing={createSign:()=>({update(){},sign(){return Buffer.from('mock')}})}
 const globals={process:{env:{FIREBASE_SERVICE_ACCOUNT_JSON:JSON.stringify({project_id:'fixture',client_email:'fixture',private_key:'fake'}),APPLE_APNS_KEY_ID:'AAAAAAAAAA',APPLE_TEAM_ID:'BBBBBBBBBB',APPLE_APNS_PRIVATE_KEY:'mock PRIVATE KEY',...overrides}},
  fetch:async(url,options)=>{
   if(url.includes('oauth2'))return Response.json({access_token:'mock',expires_in:3600})
   const {message}=JSON.parse(options.body);sends.push(message)
   return fail.has(message.token)?new Response('transient',{status:503}):Response.json({})
  }}
 const instance=()=>load('api/pocket/push-devices.ts',{'../render-durable-store.js':durable,'./gifts/arc-push.js':load('api/pocket/gifts/arc-push.ts',{'node:crypto':require('node:crypto')}),'../../src/pocket/lib/pocketInboxPolicy.js':load('src/pocket/lib/pocketInboxPolicy.ts'),'node:crypto':signing,'node:http2':http},globals)
 const one=instance(),two=instance()
 return {one,two,sends,apple,fail,add:(token,platform='android')=>one.registerPocketPushDevice(owner,token.repeat(30),platform),push:(api=one,input=notice)=>api.sendPocketPush(owner,input.eventId,input)}
}
test('settlement and scheduled retry racing across instances send once',async()=>{
 const e=env();await e.add('a')
 await Promise.all([e.push(),e.push(),e.push(e.two)])
 await e.push(e.two)
 assert.equal(e.sends.length,1);assert.equal(e.sends[0].data.path,notice.path)
 await e.one.unregisterAllPocketPushDevices(owner);await e.add('a');await e.push()
 assert.equal(e.sends.length,1)
})
test('partial delivery retries only the missed device',async()=>{
 const e=env();await e.add('a');await e.add('b')
 e.fail.add('b'.repeat(30));assert.equal(await e.push(),false)
 e.fail.clear();assert.equal(await e.push(e.two),true);await e.push()
 assert.deepEqual(e.sends.map(x=>x.token[0]),['a','b','b'])
})
test('expired and future notifications stay silent, offline expiry uses original event',async()=>{
 const e=env();await e.add('a');await e.add('b','ios')
 for(const occurredAt of [undefined,0,now-700000,now+600000])assert.equal(await e.push(e.one,{...notice,occurredAt}),false)
 assert.equal(e.sends.length+e.apple.length,0)
 await e.push(e.one,{...notice,occurredAt:now-500000})
 assert.equal(e.sends.length,1);assert.ok(parseInt(e.sends[0].android.ttl)<=100)
 assert.equal(+e.apple[0]['apns-expiration'],Math.floor(now/1000)+100)
})
test('worker uses original completion time even after a provider refresh',()=>{
 const [updated]=history.withBankFundingSource(owner,[row],[{ownerId:owner,kind:'bank_payout',metadata:{funding:'gateway-direct'},resourceId:'order',providerReference:row.bankOrderId,state:'completed',updatedAt:now-900000}])
 assert.equal(notices.pocketMoneyNotification(updated).occurredAt,now-900000)
})
test('settlement starts delivery immediately, returns receipt without waiting for push',async()=>{
 const calls=[]
 const pilot=load('api/pocket/gateway-bank-pilot.mjs',{'./push-devices.js':{sendPocketPush:(...args)=>{calls.push(args);return new Promise(()=>{})}},'../../src/pocket/lib/pocketMoneyNotification.js':notices,'./gateway-bank-history.js':history},{},'\nexport {paidReceipt}')
 const intent={state:'completed',transactionHash:hash,ownerId:owner,providerReference:row.bankOrderId,updatedAt:now,createdAt:now-60000}
 const order={paycrest_order_id:row.bankOrderId,fiat_currency:'NGN',amount_ngn:'1000',amount_usdc:'0.71',bank_name:'Sample',bank_account_name:'Recipient'}
 const result=await pilot.paidReceipt('order',intent,order,hash)
 assert.equal(result.state,'settled');assert.equal(calls.length,1);assert.equal(calls[0][0],owner);assert.equal(calls[0][1],notice.eventId);assert.equal(calls[0][2].body,notice.body)
 await pilot.paidReceipt('order',intent,order,'bad');assert.equal(calls.length,1)
})

test('bank retry is independent of wallet RPC availability and ignores duplicate rows',async()=>{
 const worker=load('api/pocket/money-push-worker.ts',{
  './request-store.js':{pocketRequestRepository:{}},
  '../../src/pocket/lib/pocketMoneyNotification.js':notices
 },{console:{error(){}}})
 const sent=[]
 const result=await worker.runPocketMoneyPushWorker({
  configured:()=>true,selectOwners:x=>x,listOwners:async()=>[owner],
  readContext:async()=>[row,row,{...row,bankOrderId:'old',statusUpdatedAt:now-700000}],
  sendPush:async(o,id)=>{sent.push([o,id]);return true},
  readActivity:async()=>{throw Error('offline')},readWallets:async()=>[],listActions:async()=>[],listRequests:async()=>[]
 })
 assert.equal(result.errors,1)
 assert.deepEqual(sent,[[owner,notice.eventId]])
})
test('a verified refund gets a separate event and a stable time',async()=>{
 const [updated]=history.withBankFundingSource(owner,[{...row,bankSettlementStatus:'refunded'}],[{ownerId:owner,kind:'bank_payout',metadata:{funding:'gateway-direct'},resourceId:'order',providerReference:row.bankOrderId,state:'failed',failureCode:'PROVIDER_REFUNDED',updatedAt:now-40000}])
 const refund=notices.pocketMoneyNotification(updated)
 assert.equal(refund.occurredAt,now-40000)
 assert.notEqual(refund.eventId,notice.eventId)
 const e=env();await e.add('a');await e.push();await e.push(e.two,refund);await e.push(e.one,refund)
 assert.equal(e.sends.length,2)
})
test('no registered device can retry later, unrelated owners receive nothing',async()=>{
 const e=env()
 await e.one.registerPocketPushDevice('different','z'.repeat(30),'android')
 assert.equal(await e.push(),false)
 await e.add('a');assert.equal(await e.push(),true)
 assert.deepEqual(e.sends.map(x=>x.token[0]),['a'])
})

test('Base sender notification races with the scheduled scan without duplicate delivery',async()=>{
 const e=env();await e.add('a')
 const n={...notice,eventId:'pocket-payment:wallet-withdrawal:base:'+hash+':0x11:completed',title:'USDC sent'}
 await Promise.all([e.push(e.one,n),e.push(e.two,n)])
 await e.push(e.two,n)
 assert.equal(e.sends.length,1)
 await e.one.unregisterAllPocketPushDevices(owner)
 await e.add('a')
 await e.push(e.two,n)
 assert.equal(e.sends.length,1)
 const retry={...n,eventId:n.eventId.replace('0x11','0x12')}
 e.fail.add('a'.repeat(30))
 assert.equal(await e.push(e.one,retry),false)
 e.fail.clear()
 assert.equal(await e.push(e.two,retry),true)
 assert.equal(e.sends.length,3)
})

test('incomplete APNs cannot block or duplicate Android bill refunds',async()=>{
 const e=env({APPLE_APNS_PRIVATE_KEY:''})
 await e.add('a');await e.add('b','ios')
 const bill={...notice,eventId:'pocket-payment:bills:fixture:refunded',title:'Refund completed'}
 await e.push(e.one,bill);await e.push(e.two,bill)
 assert.equal(e.sends.length,1);assert.equal(e.apple.length,0)
})
test('invalid Firebase credentials do not block Apple delivery',async()=>{
 const e=env({FIREBASE_SERVICE_ACCOUNT_JSON:'invalid'})
 await e.add('a');await e.add('b','ios')
 await e.push();await e.push(e.two)
 assert.equal(e.apple.length,1);assert.equal(e.sends.length,0)
})

test('a restart cannot replay old Pocket Cash credits or withdrawals',async()=>{
 for(const event of ['gateway','cash-send']){
  const e=env();await e.add('a')
  const cash={...notice,eventId:'pocket-payment:'+event+':fixture:completed'}
  for(const age of [11*3600000,600001,-10000])assert.equal(await e.push(e.one,{...cash,occurredAt:Date.now()-age}),false)
  assert.equal(e.sends.length,0)
  assert.equal(await e.push(e.one,{...cash,occurredAt:Date.now()-570000}),true)
  assert(Number.parseInt(e.sends[0].android.ttl)<=30)
 }
})
