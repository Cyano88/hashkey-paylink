import {createHash,verify,type KeyObject} from 'node:crypto'
import {circleNotificationKey} from './circle-notification-key.js'
import {findPaymentCircleLinkByWallet} from '../privy-circle-link.js'
import {mutateDurableJson,queryDurablePostgres,withDurableSessionLock,hasRenderDurableStore} from '../render-durable-store.js'
import {persistObservedWalletActivity} from './activity-feed.js'
import {NotifiedBeforeCompletion,verifyWalletEvent} from './wallet-event-proof.js'
import {queueWalletEventPushes} from './wallet-event-push.js'
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const chains=new Set(['BASE','ARB','ARC','SOL','ETH','MATIC','POLYGON'])
export type WalletEvent={signedSend?:{hash:string;reference:string};notified?:boolean;inbound?:boolean;walletId:string;transactionId:string;blockchain:string;receivedAt:number;nextAt:number;attempts:number;state?:'CONFIRMED'|'COMPLETE';done?:boolean}
const prefix='pocket:wallet-event:v1:'
export function walletEventKey(e:Pick<WalletEvent,'walletId'|'transactionId'>){return prefix+createHash('sha256').update(e.walletId+':'+e.transactionId).digest('hex')}
export function mergeWalletEvent(old:WalletEvent|null|undefined, event:WalletEvent):WalletEvent {
 if(!old)return event
 if(old.done||old.state==='COMPLETE'||event.state!=='COMPLETE')return old
 return {...old,state:'COMPLETE',nextAt:event.receivedAt}
}
export function createWalletEventWebhook(d:{key(id:string):Promise<KeyObject>;save(event:WalletEvent):Promise<unknown>;now?:()=>number}){
 return async(req:any,res:any)=>{
  res.setHeader('Cache-Control','no-store')
  if(req.method==='HEAD')return res.status(200).end()
  if(req.method!=='POST')return res.status(405).end()
  const keyId=req.headers['x-circle-key-id'],signature=req.headers['x-circle-signature']
  if(!Buffer.isBuffer(req.body)||req.body.length>32768||typeof keyId!=='string'||!uuid.test(keyId)||typeof signature!=='string'||signature.length>256||!/^[a-zA-Z0-9+/]+={0,2}$/.test(signature))return res.status(401).json({ok:false})
  try{
   if(!verify('sha256',req.body,await d.key(keyId),Buffer.from(signature,'base64')))return res.status(401).json({ok:false})
   let body:any;try{body=JSON.parse(req.body.toString('utf8'))}catch{return res.status(400).json({ok:false})}
   if(!['transactions.inbound','transactions.outbound'].includes(body.notificationType))return res.status(200).json({ok:true})
   const n=body.notification
   if(!n||!uuid.test(n.id||'')||!uuid.test(n.walletId||'')||!chains.has(n.blockchain))return res.status(400).json({ok:false})
   if(!['CONFIRMED','COMPLETE'].includes(n.state))return res.status(200).json({ok:true})
   const now=(d.now||Date.now)()
   // Only a verified outbound webhook can supply the early notification evidence.
   const signedSend=body.notificationType==='transactions.outbound'&&n.blockchain==='BASE'&&n.state==='CONFIRMED'&&
    typeof n.txHash==='string'&&/^0x[0-9a-f]{64}$/i.test(n.txHash)&&typeof n.refId==='string'&&/^ps1-[0-9a-f]{32}$/.test(n.refId)
     ?{hash:n.txHash,reference:n.refId}:undefined
   await d.save({...(signedSend?{signedSend}:{}),...(body.notificationType==='transactions.inbound'?{inbound:true}:{}),walletId:n.walletId,transactionId:n.id,blockchain:n.blockchain,receivedAt:now,nextAt:now,attempts:0,state:n.state})
   return res.status(200).json({ok:true})
  }catch{return res.status(503).json({ok:false})}
 }
}
export default createWalletEventWebhook({key:circleNotificationKey,save:async event=>{
 // Ignore other products/unlinked wallets; never infer ownership from an address.
 const link=await findPaymentCircleLinkByWallet(event.walletId)
 if(!link||link.circleBlockchain!==event.blockchain)return
 let wake=false
 await mutateDurableJson<WalletEvent>(walletEventKey(event),old=>{
  const next=mergeWalletEvent(old,event)
  wake=next!==old
  return next
 })
 // New evidence wakes the verifier once. Replayed callbacks keep their existing schedule.
 if(wake)void drainWalletEvents().catch(()=>console.warn('[wallet-events] worker deferred'))
}})
let running=false
export async function drainWalletEvents(){
 if(running||!hasRenderDurableStore())return
 running=true
 try{await withDurableSessionLock('pocket:wallet-event-worker:v1',async()=>{
  const pending=await queryDurablePostgres<{store_key:string;value:WalletEvent}>("select store_key,value from render_durable_kv where store_key like 'pocket:wallet-event:v1:%' and coalesce((value->>'done')::boolean,false)=false and (value->>'nextAt')::numeric <= $1 order by updated_at limit 4",[Date.now()])
  for(const {store_key:key,value:event} of pending.rows){
   try{
    const link=await findPaymentCircleLinkByWallet(event.walletId)
    if(!link||link.circleBlockchain!==event.blockchain)throw Error('Wallet link unavailable.')
    const rows=await verifyWalletEvent(event,link,undefined,async notice=>{
     const {sendPocketPush}=await import('./push-devices.js')
     return sendPocketPush(link.privyUserId,notice.eventId,notice)
    })
    await persistObservedWalletActivity(link.privyUserId,rows)
    await queueWalletEventPushes(link.privyUserId,rows)
    await mutateDurableJson<WalletEvent>(key,old=>({...old!,done:true}))
    console.info('[wallet-events]',JSON.stringify({network:link.chain,result:rows.length?'verified':'no-supported-transfer',rows:rows.length}))
   }catch(error){
    if(error instanceof NotifiedBeforeCompletion){
     // Keep the durable job open. A concurrent COMPLETE callback must still win.
     await mutateDurableJson<WalletEvent>(key,old=>old?.done||old?.state==='COMPLETE'?old:{...old!,notified:true,nextAt:Date.now()+30000})
     console.info('[wallet-events] verified sender notified; completion pending')
     continue
    }
    await mutateDurableJson<WalletEvent>(key,old=>old?.done||(old?.state==='COMPLETE'&&event.state!=='COMPLETE')?old:({...old!,attempts:(old?.attempts||0)+1,nextAt:Date.now()+Math.min(3600000,30000*2**Math.min(old?.attempts||0,7))}))
    const reason=error instanceof Error&&['Wallet event not complete.','Wallet event confirmation pending.','Wallet event block changed.','Wallet event lookup unavailable.','Direct send proof mismatch.','Sender push deferred.'].includes(error.message)?error.message:'Other verification failure'
    console.warn('[wallet-events] verification pending',JSON.stringify({network:event.blockchain,source:event.signedSend?'signed':'lookup',attempt:event.attempts+1,reason}))
   }
  }
  const {drainStockReceipts}=await import('./base-stock-received.js')
  await drainStockReceipts()
 })}finally{running=false}
}

