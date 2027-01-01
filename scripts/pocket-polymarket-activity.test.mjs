import {test} from 'node:test'
import assert from 'node:assert/strict'
import {marketEvents,marketNotice,notifyMarketCredit,mergeMarketEvents,deferMarketPush} from '../api/pocket/polymarket-activity.ts'
const hash=n=>'0x'+String(n).repeat(64)
const wallet='0x'+'1'.repeat(40),market='0x'+'2'.repeat(40),target='0x'+'c'.repeat(40)
const now=Date.now()
const fund={state:'credited',amount:'2100000',credited:'2099999',source:hash(1),destination:hash(2),wallet,market,target,expires:now-40000,sourceTime:now-60000,creditedAt:now-50000}
const withdrawal={state:'credited',amount:'2000000',credited:'2000000',source:hash(3),destination:hash(4),base:wallet,market,target,expires:now-50000,creditedAt:now-10000}
const events=marketEvents({current:fund,history:[fund]},{current:withdrawal})
const debit={txHash:hash(1),eventId:'debit',chain:'base',source:'wallet-withdrawal',assetSymbol:'USDC',direction:'out',recipient:target,ts:now-45000,paycrestStatus:'confirmed',payer:wallet,amount:'2.1'}
const credit={...debit,eventId:'credit',source:'wallet-deposit',direction:'in',txHash:hash(4),recipient:wallet,payer:target,amount:'2'}
test('one verified row per movement, unrelated same amount and other networks stay visible',()=>{
 const rows=mergeMarketEvents([debit,credit,{...debit,chain:'arc'},{...credit,txHash:hash(9)}],events)
 assert.equal(rows.length,4)
 assert.equal(rows.filter(x=>x.marketTransfer).length,2)
 assert.equal(rows.find(x=>x.marketTransfer?.direction==='withdraw').amount,'2')
 assert.equal(rows.find(x=>x.marketTransfer?.direction==='fund').marketTransfer.creditedUnits,'2099999')
 for(const row of events.rows){
  const notice=marketNotice(row)
  assert.equal(new URL(notice.path,'https://pocket.hashpaylink.com').searchParams.get('receipt'),row.eventId)
  assert.ok(!JSON.stringify(row).includes(target))
 }
 assert.match(marketNotice(events.rows[0]).body,/2\.10 pUSD/)
 assert.match(marketNotice(events.rows[1]).body,/2.00 USDC/)
})
test('no success on failed, partial, pending or unverified rows',()=>{
 for(const patch of [{state:'failed'},{state:'sent'},{credited:'0'},{destination:'bad'},{source:''}]){
  assert.equal(marketEvents({current:{...fund,...patch}}).rows.length,0)
 }
 const pending=marketEvents({current:{...fund,state:'sent'}},{current:{...withdrawal,state:'submitted'}})
 assert.ok(deferMarketPush(debit,pending,now))
 assert.ok(deferMarketPush(credit,pending,now))
 assert.ok(!deferMarketPush({...debit,txHash:hash(7)},pending,now))
 assert.ok(!deferMarketPush({...credit,recipient:market},pending,now))
 assert.ok(!deferMarketPush(credit,pending,now+700000))
})

test('worker sends one receipt-linked notice per completed transfer and no raw USDC notices',async()=>{
 const {runPocketMoneyPushWorker}=await import('../api/pocket/money-push-worker.ts')
 const pushes=[]
 const result=await runPocketMoneyPushWorker({
   configured:()=>true,now:()=>now,listOwners:async()=>['u'],selectOwners:async owners=>owners,
   readMarkets:async()=>events,readContext:async()=>[],listRequests:async()=>[],readWallets:async()=>[],
   listActions:async()=>[],readActivity:async()=>[debit,credit],stockFees:async()=>new Set(),
   readDeferred:async()=>[],saveDeferred:async()=>{},readEventPushes:async()=>[],acknowledgeEventPushes:async()=>{},
   sendPush:async(owner,id,payload)=>{pushes.push({owner,id,...payload});return true}
 })
 assert.equal(result.errors,0)
 assert.equal(pushes.length,2)
 for(const p of pushes){
  assert.equal(p.owner,'u')
  assert.ok(events.rows.some(row=>row.eventId===p.id))
  assert.equal(p.path,'/activity?receipt='+encodeURIComponent(p.id))
 }
})

test('stale trade pushes are dropped before delivery',async()=>{
 const {sendPocketPush}=await import('../api/pocket/push-devices.ts')
 const id='polymarket:order:'+hash(8)
 const push={title:'Position sold',body:'Fixture',path:'/activity'}
 for(const occurredAt of [undefined,Date.now()-601000,Date.now()+120000]){
  assert.equal(await sendPocketPush('fixture',id,{...push,occurredAt}),false)
 }
})

test('immediate settlement alerts use the worker ID, timestamp and payload only for recent verified credits',async()=>{
 const calls=[]
 const send=async(...args)=>{calls.push(args);return true}
 for(const [dir,job,row] of [['fund',fund,events.rows[0]],['withdraw',withdrawal,events.rows[1]]]){
  for(const bad of [{state:'sent'},{destination:undefined},{creditedAt:now-610000},{creditedAt:now+120000}]){
   assert.equal(await notifyMarketCredit('u',dir,{...job,...bad},send),false)
  }
  assert.equal(await notifyMarketCredit('u',dir,job,send),true)
  assert.deepEqual(calls.pop(),['u',row.eventId,marketNotice(row)])
  assert.equal(marketNotice(row).occurredAt,job.creditedAt)
 }
 assert.equal(calls.length,0)
})

test('observed withdrawal and final settlement share a single push identity and exact receipt',async()=>{
 const job={...withdrawal,state:'sent',destination:undefined,credited:undefined,creditedAt:undefined,amount:'3302953',
  observed:{at:now-1000,txHash:hash(4),creditedUnits:'3302383'}}
 const final={...job,state:'credited',observed:undefined,creditedAt:now-1000,destination:hash(4),credited:'3302383'}
 const early=marketEvents(undefined,{current:job})
 const [row]=early.rows
 assert.equal(row.paycrestStatus,'processing')
 assert.equal(row.marketTransfer.confirming,true)
 assert.equal(row.marketTransfer.creditedUnits,'3302383')
 assert.equal(mergeMarketEvents([credit],early).length,1)
 assert.equal(marketNotice(row).body,'3.30 USDC received on Base.')
 const calls=[]
 const send=async(...args)=>{calls.push(args);return true}
 for(const j of [job,final])assert.equal(await notifyMarketCredit('u','withdraw',j,send),true)
 assert.deepEqual(calls[0],calls[1])
 for(const bad of [undefined,{...job.observed,at:now-601000},{...job.observed,txHash:'bad'},{...job.observed,creditedUnits:'0'}]){
  assert.equal(await notifyMarketCredit('u','withdraw',{...job,observed:bad},send),false)
 }
 assert.equal(calls.length,2)
 assert.equal(marketEvents(undefined,{current:final}).rows[0].paycrestStatus,'confirmed')
})
