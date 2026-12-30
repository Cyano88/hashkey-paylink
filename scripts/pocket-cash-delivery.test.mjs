import test from 'node:test'
import assert from 'node:assert/strict'
import {cashTransferNotice,markCashWithdrawals,withdrawalNotice,gatewayCashNotice} from '../api/pocket/gateway-cash-notification.ts'
import {cashSendHistory} from '../api/pocket/gateway-send-history.ts'
import {runPocketMoneyPushWorker} from '../api/pocket/money-push-worker.ts'
import {sendPocketPush} from '../api/pocket/push-devices.ts'
import {deliverGiftDevices,deviceDelivery} from '../api/pocket/gifts/arc-push.ts'
const now=Date.now(),hash='0x'+'b'.repeat(64),recipient='0x'+'a'.repeat(40)
const payment='cash-send:12345678-1234-4123-8123-123456789012'
const event={id:'a',state:'completed',hash,credit:'2000000',credited_ms:now}
const [out]=await cashSendHistory('owner',async()=>[{payment,tx:hash,recipient,total:'1000000',fee:'5000',maximum:'1010000',network:'base',ts:String(now-60000)}])
test('push distinguishes self even if the wallet lookup is unavailable',async()=>{
 const entry={payment,tx:hash,recipient,total:'1000000',network:'base',ts:String(now-60000)}
 const rows=await cashSendHistory('owner',async()=>[entry,{...entry,own:'true'}],true)
 assert.equal(rows.length,1)
 const [row]=await markCashWithdrawals('owner',rows,async()=>{throw Error()})
 assert.equal(cashTransferNotice(row).title,'Cash withdrawn')
})
const [own]=await markCashWithdrawals('owner',[out],async()=>recipient)
test('wallet ownership, pending state and receipt link',async()=>{
 assert.equal(withdrawalNotice(out),null)
 assert.equal(cashTransferNotice(out).body,'1.00 USDC sent from Pocket Cash on Base.')
 assert.equal(cashTransferNotice({...out,amount:'0.2'}).body,'0.20 USDC sent from Pocket Cash on Base.')
 assert.equal(cashTransferNotice({...out,amount:'0.000001',chain:'solana'}).body,'0.000001 USDC sent from Pocket Cash on Solana.')
 assert.equal(cashTransferNotice(out).eventId,withdrawalNotice(own).eventId)
 assert.equal(cashTransferNotice({...out,txHash:''}),null)
 assert.equal(cashTransferNotice({...out,paycrestStatus:'processing'}),null)
 assert.equal(withdrawalNotice({...own,txHash:''}),null)
 assert.equal(withdrawalNotice({...own,paycrestStatus:'processing'}),null)
 assert.equal(withdrawalNotice(own).body,'1 USDC added to your Base wallet.')
 assert.equal(own.cashMaxDebit,'1.01')
 assert.equal(own.feeAmount,'0.005')
 assert.equal(withdrawalNotice(own).path,'/activity?receipt='+encodeURIComponent(out.eventId))
 assert.equal(gatewayCashNotice(event).path,'/activity?receipt=gateway%3Aa')
 assert.equal(gatewayCashNotice({...event,state:'settling'}),null)
 const [sol]=await markCashWithdrawals('owner',[{...out,chain:'solana',recipient:'Abc'}],async()=>'abc')
 assert.equal(withdrawalNotice(sol),null)
})
test('one withdrawal, no raw USDC mint and no days-old replay',async()=>{
 const sent=[]
 const raw={...out,source:'wallet-deposit',direction:'in',payer:'mint',eventId:'raw',paycrestStatus:'confirmed'}
 let deferred=[]
 const run=async sends=>runPocketMoneyPushWorker({configured:()=>true,listOwners:async()=>['owner'],selectOwners:async x=>x,
 readWallets:async()=>[],listActions:async()=>[],listRequests:async()=>[],readContext:async()=>[],
 readEventPushes:async()=>[{...raw,txHash:'0x'+'d'.repeat(64),eventId:'old',ts:now-86400001}],
 readDeferred:async()=>deferred,saveDeferred:async(_,rows)=>{deferred=rows},acknowledgeEventPushes:async()=>{},
 cashEvents:async()=>[{...event,credited_ms:now-11*3600000}],cashSends:async()=>sends,
 readActivity:async()=>[raw],now:()=>now,sendPush:async(o,id,n)=>{sent.push(n.title);return true}})
 const pending=await run([{...own,txHash:'',paycrestStatus:'processing'}])
 assert.equal(pending.errors,0)
 assert.equal(deferred.length,1)
 assert.deepEqual(sent,[])
 const result=await run([own,own])
 assert.equal(deferred.length,0)
 assert.equal(result.errors,0)
 assert.deepEqual(sent,['Cash withdrawn'])
 await run([out,out,{...out,providerReference:'cash-send:old',ts:now-3600000}])
 assert.deepEqual(sent,['Cash withdrawn','USDC sent'])
 assert.equal(await sendPocketPush('fixture','pocket-payment:gateway:a:completed',{occurredAt:now-86400001}),false)
})
test('second phone retry skips the successful phone',async()=>{
 const devices=['first','second'].map(token=>({token,ownerId:'owner'})),calls=[]
 const send=async({token})=>{calls.push(token);return {ok:token==='first'||calls.length===3,token,body:''}}
 const first=await deliverGiftDevices('key',devices,{},send)
 assert.equal(first.complete,false)
 const second=await deliverGiftDevices('key',devices,{[deviceDelivery('key','first')]:now},send)
 assert.equal(second.complete,true)
 assert.deepEqual(calls,['first','second','second'])
})
