import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {createWalletEventWebhook,walletEventKey,mergeWalletEvent} from '../api/pocket/wallet-event-inbox.ts'
import {verifyWalletEvent} from '../api/pocket/wallet-event-proof.ts'
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
const id='11111111-1111-4111-8111-111111111111',walletId='22222222-2222-4222-8222-222222222222',keyId='33333333-3333-4333-8333-333333333333'
const store=new Map();let fail=false
const handler=createWalletEventWebhook({key:async()=>publicKey,save:async e=>{if(fail)throw Error('db');if(!store.has(walletEventKey(e)))store.set(walletEventKey(e),e)},now:()=>123})
const payload={notificationType:'transactions.inbound',notification:{id,walletId,blockchain:'BASE',state:'COMPLETE'}}
async function send(body=payload,tamper=false){const raw=Buffer.from(JSON.stringify(body)),sig=sign('sha256',raw,privateKey).toString('base64');const res={code:0,setHeader(){},status(n){this.code=n;return this},json(){return this},end(){return this}};await handler({method:'POST',headers:{'x-circle-key-id':keyId,'x-circle-signature':sig},body:tamper?Buffer.concat([raw,Buffer.from(' ')]):raw},res);return res.code}
assert.equal(await send(payload,true),401);assert.equal(store.size,0)
assert.equal(await send(),200);assert.equal(await send(),200);assert.equal(store.size,1)
fail=true;assert.equal(await send(),503);fail=false
assert.equal(await send({...payload,notification:{...payload.notification,state:'QUEUED'}}),200)
const hash='0x'+'a'.repeat(64),blockHash='0x'+'b'.repeat(64),address='0x'+'1'.repeat(40),other='0x'+'2'.repeat(40),topic=a=>'0x'+a.slice(2).padStart(64,'0')
const link={privyUserId:'owner',chain:'base',circleWalletId:walletId,circleWalletAddress:address,circleBlockchain:'BASE',updatedAt:0}
let circle={id,walletId,blockchain:'BASE',state:'COMPLETE',txHash:hash},changed=false,unfinal=false,reads=0
const token='0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const log={address:token,transactionHash:hash,blockNumber:'0x10',blockHash,logIndex:'0x0',data:'0x'+(1000000n).toString(16).padStart(64,'0'),topics:['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',topic(other),topic(address)]}
const deps={fetch:async()=>Response.json({data:{transaction:circle}}),read:async(_network,method,params)=>{reads++;if(method==='eth_getTransactionReceipt')return {transactionHash:hash,status:'0x1',blockNumber:'0x10',blockHash};if(method==='eth_getBlockByNumber')return {number:params[0]==='latest'?(unfinal?'0xf':'0x20'):'0x10',hash:changed?'0x'+'c'.repeat(64):blockHash,timestamp:'0x6553f100'};if(method==='eth_getLogs')return [log];throw Error(method)}}
const event={walletId,transactionId:id,blockchain:'BASE',receivedAt:0,nextAt:0,attempts:0}
const rows=await verifyWalletEvent(event,link,deps);assert.equal(rows.length,1);assert.equal(rows[0].amount,'1');assert.equal(rows[0].direction,'in')
circle={...circle,walletId:id};reads=0;await assert.rejects(verifyWalletEvent(event,link,deps));assert.equal(reads,0)
circle={...circle,walletId,state:'CONFIRMED'};await assert.rejects(verifyWalletEvent(event,link,deps));assert.equal(reads,0)
circle={...circle,state:'COMPLETE'};changed=true;await assert.rejects(verifyWalletEvent(event,link,deps),/changed/);changed=false;unfinal=true;await assert.rejects(verifyWalletEvent(event,link,deps),/confirmation/)
console.log('PASS signed raw-body validation, duplicate inbox identity, storage retry, authenticated owner/state binding, confirmed canonical proof and exact transfer rows')

const {mergeWalletEventPushes}=await import('../api/pocket/wallet-event-push.ts')
const saved=mergeWalletEventPushes(undefined,[{eventId:'a'},{eventId:'b'}]);assert.equal(Object.keys(mergeWalletEventPushes(saved,[{eventId:'a'}])).length,2)
assert.throws(()=>mergeWalletEventPushes(Object.fromEntries(Array.from({length:1000},(_,i)=>[String(i),{eventId:String(i)}])),[{eventId:'new'}]),/full/)
console.log('PASS bounded idempotent durable event push queue')

const waiting={...event,state:'CONFIRMED',attempts:3,nextAt:120000}
const complete={...event,state:'COMPLETE',receivedAt:15000}
const awakened=mergeWalletEvent(waiting,complete)
assert.equal(awakened.nextAt,15000)
assert.equal(mergeWalletEvent(awakened,complete),awakened)
assert.equal(mergeWalletEvent(awakened,waiting),awakened)
const finished={...awakened,done:true}
assert.equal(mergeWalletEvent(finished,complete),finished)
console.log('PASS completion wakes a waiting event once, preserving duplicate suppression')

const {directSendRef}=await import('../api/pocket/direct-send-notice.ts')
const {NotifiedBeforeCompletion}=await import('../api/pocket/wallet-event-proof.ts')
const refId=directSendRef(walletId,'USDC',other,'1000000')
circle={...circle,state:'CONFIRMED',operation:'CONTRACT_EXECUTION',refId}
changed=false;unfinal=false
const outbound={...log,topics:[log.topics[0],topic(address),topic(other)]}
const fee={...outbound,logIndex:'0x1',data:'0x'+(3268n).toString(16).padStart(64,'0')}
let matchedLogs=[fee,outbound]
const sendDeps={...deps,read:async(...args)=>{
 if(args[1]==='eth_getLogs')return matchedLogs
 const value=await deps.read(...args)
 return args[1]==='eth_getBlockByNumber'?{...value,timestamp:'0x'+Math.floor(Date.now()/1000).toString(16)}:value
}}
const alerts=[]
const notify=async n=>{alerts.push(n);return true}
await assert.rejects(verifyWalletEvent(waiting,link,sendDeps,notify),NotifiedBeforeCompletion)
assert.equal(alerts[0].eventId,'pocket-payment:wallet-withdrawal:base:'+hash+':0x0:completed')
assert.equal(alerts[0].body,'USDC 1 sent on Base.')
for(const e of [{...waiting,inbound:true},{...waiting,notified:true}])await assert.rejects(verifyWalletEvent(e,link,sendDeps,notify),/not complete/)
for(const logs of [[fee],[log],[{...outbound,topics:[log.topics[0],topic(address),topic('0x'+'4'.repeat(40))]}]]){
 matchedLogs=logs;await assert.rejects(verifyWalletEvent(waiting,link,sendDeps,notify),/Direct send proof mismatch/)
}
matchedLogs=[outbound];changed=true
await assert.rejects(verifyWalletEvent(waiting,link,sendDeps,notify),/changed/)
changed=false
circle.refId='hashpaylink-base'
await assert.rejects(verifyWalletEvent(waiting,link,sendDeps,notify),/not complete/)
circle={...circle,state:'COMPLETE',refId}
assert.equal((await verifyWalletEvent({...complete,notified:true},link,sendDeps,notify)).length,1)
assert.equal(alerts.length,1)
console.log('PASS only the verified sender principal gets an early alert; final processing remains separate')

const callback={notificationType:'transactions.outbound',notification:{...payload.notification,state:'CONFIRMED',txHash:hash,refId}}
store.clear()
assert.equal(await send(callback,true),401)
assert.equal(store.size,0)
assert.equal(await send(callback),200)
const signedEvent=[...store.values()][0]
assert.deepEqual(signedEvent.signedSend,{hash,reference:refId})
const offlineLookup={...sendDeps,fetch:async()=>{throw Error('Circle unavailable')}}
await assert.rejects(verifyWalletEvent(signedEvent,link,offlineLookup,notify),NotifiedBeforeCompletion)
assert.equal(alerts.length,2)
await assert.rejects(verifyWalletEvent({...signedEvent,notified:true},link,offlineLookup,notify),/Circle unavailable/)
await assert.rejects(verifyWalletEvent({...signedEvent,attempts:1},link,offlineLookup,notify),/Circle unavailable/)
await assert.rejects(verifyWalletEvent(signedEvent,link,offlineLookup,async()=>false),/Sender push deferred/)
const completed=mergeWalletEvent(signedEvent,complete)
assert.equal((await verifyWalletEvent({...completed,notified:true},link,sendDeps,notify)).length,1)
assert.equal(alerts.length,2)
for(const invalid of [{...callback,notificationType:'transactions.inbound'},...[
 {state:'COMPLETE'},{refId:'unrelated'},{txHash:'0x0'},{blockchain:'SOL'}
].map(change=>({...callback,notification:{...callback.notification,...change}}))]){
 store.clear()
 assert.equal(await send(invalid),200)
 assert.equal([...store.values()][0].signedSend,undefined)
}
console.log('PASS signed callback can notify with Circle lookup offline, never completes settlement or bypasses retry checks')
