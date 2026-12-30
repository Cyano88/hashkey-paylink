import {createHash} from 'node:crypto'
import {parseUnits} from 'viem'
import {readCircleLink} from '../privy-circle-link.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {cashReviewKey} from './gateway-send.js'
import {earlyServiceReceipt} from './gateway-multi-journal.mjs'
import {multiAuthorization} from './gateway-multi.mjs'
import {serviceTerms,type Service,type ServiceReservation} from './gateway-services.js'

function check(ok:unknown):asserts ok {if(!ok)throw Error('Payment unavailable.')}
function key(service:Service){return 'service:'+service.kind+':'+service.item.id}
export function serviceDetails(service:Service){
 const {item}=service
 const [payer,recipient,amount,expiresAt]=service.kind==='bill'
  ?[service.item.payerWallet,service.item.treasuryAddress,service.item.amountUsdc,service.item.quoteExpiresAt] as const
  :[service.item.payer,service.item.treasury,service.item.price.total,service.item.expiresAt] as const
 const total=String(parseUnits(amount,6))
 const revision=createHash('sha256').update(JSON.stringify([key(service),item.ownerId,payer,recipient,total,expiresAt,service.kind==='bill'?service.item.requestFingerprint:service.item.fingerprint])).digest('hex')
 return {payment:key(service),payer:payer.toLowerCase(),recipient:recipient.toLowerCase(),total,expiresAt,revision}
}

// Only the reconciliation worker can write transactions, after checking the mint event,
// exact transfer-spec hash, token, recipient, chain and amount.
export async function serviceDelivery(service:Service,query=queryDurablePostgres){
 return (await serviceEvidence(service,query))?.tx??null
}
export async function serviceEvidence(service:Service,query=queryDurablePostgres,finalOnly=false){
 const cash=service.item.serviceCash
 const {payment,revision,recipient,total,expiresAt}=serviceDetails(service)
 check(cash&&cash.revision===revision&&cash.authorizedAt<expiresAt)
 const {rows}=await query<{tx:string;fee?:string}>(`SELECT transactions->>0 AS tx,proofs->0->>'serviceFee' AS fee FROM pocket_gateway_multi_v1
  WHERE owner=$1 AND payment=$2 AND dispatched IS NOT NULL AND total=$3
  AND (due IS NULL OR ($8::boolean AND proofs->0->>'serviceObserved'='true' AND dispatched>now()-interval '15 minutes'))
  AND jsonb_array_length(transactions)=1
  AND proofs->0->>'serviceRevision'=$4 AND proofs->0->>'recipient'=$5
  AND ((NOT $9::boolean AND jsonb_array_length(proofs)=1 AND proofs->0->>'domain'=$6 AND (proofs->0->>'units')::bigint=$3)
    OR ($9::boolean AND jsonb_array_length(proofs)=2
     AND proofs->1->>'serviceRevision'=$4 AND proofs->1->>'recipient'=$5
     AND (proofs->0->>'domain',proofs->1->>'domain') IN (('6','26'),('26','6'))
     AND proofs->0->>'hash'<>proofs->1->>'hash'
     AND (proofs->0->>'units')::bigint>0 AND (proofs->1->>'units')::bigint>0
     AND (proofs->0->>'units')::bigint+(proofs->1->>'units')::bigint=$3))
  AND dispatched<to_timestamp($7::double precision/1000)`,
  [service.item.ownerId,payment,total,revision,recipient,String(cash.domain),expiresAt,!finalOnly&&earlyServiceReceipt(service.item.ownerId,payment),cash.split===true])
 if(!rows.length)return null
 check(rows.length===1&&/^0x[a-f0-9]{64}$/.test(rows[0].tx))
 return rows[0]
}

// Absence is conclusive only after an authorization has reserved the order.
// Any dispatched record, including one with a lost HTTP response, prevents release.
export async function serviceNeverSent(service:Service,query=queryDurablePostgres){
 return (await pendingServiceStatus(service,query)).unsent
}

// A fee is available before finality. Never use it as evidence of delivery.
// Keep the existence check broad: a mismatched reservation must still block retries.
export async function pendingServiceStatus(service:Service,query=queryDurablePostgres){
 const cash=service.item.serviceCash
 const {payment,revision}=serviceDetails(service)
 check(cash&&cash.revision===revision&&service.item.state==='awaiting_payment'&&!service.item.txHash)
 const {rows}=await query<{fee:string|null}>(`SELECT CASE WHEN dispatched IS NOT NULL
   AND owner=$2 AND proofs->0->>'serviceRevision'=$3 AND jsonb_array_length(proofs)=$4
   THEN proofs->0->>'serviceFee' END AS fee
   FROM pocket_gateway_multi_v1 WHERE payment=$1 AND (dispatched IS NOT NULL OR expires>clock_timestamp())`,
   [payment,service.item.ownerId,revision,cash.split?2:1])
 const fee=rows.length===1?rows[0].fee:null
 return {unsent:rows.length===0,fee:fee&&/^\d{1,18}$/.test(fee)?fee:undefined}
}

// One authenticated account for the controlled release. No global or wildcard fallback.
export function serviceCashAllowed(owner:string,target=process.env.POCKET_SERVICE_CASH_OWNER_SHA256){
 return !!owner&&!!target&&/^[a-f0-9]{64}$/.test(target)&&createHash('sha256').update(owner).digest('hex')===target
}

export async function servicePayment(owner:string,b:Record<string,unknown>,treasury:string,
 read:()=>Promise<Service>,reserve:(cash:ServiceReservation)=>Promise<unknown>):Promise<Record<string,unknown>>{
 check(serviceCashAllowed(owner))
 const {bankGatewayRuntime}=await import('./gateway-review.js')
 const {ready,clients,journal,arcEnabled}=bankGatewayRuntime()
 check(ready&&clients.base)
 if(b.action==='cash-prepare'&&b.domain===undefined){
  const {linkedSources}=await import('./gateway-unified.js')
  const {sources}=await linkedSources(owner)
  for(const domain of [26,6]){
   if((domain===26&&!arcEnabled)||!sources.some(s=>s.domain===domain))continue
   try{return await servicePayment(owner,{...b,domain},treasury,read,reserve)}
   catch(error){if(!(error instanceof Error)||error.message!=='cash-insufficient')throw error}
  }
  if(b.allowSplit===true&&arcEnabled&&[26,6].every(d=>sources.some(s=>s.domain===d))&&
     sources.find(s=>s.domain===6)?.depositor===sources.find(s=>s.domain===26)?.depositor){
   try{return await servicePayment(owner,{...b,domain:26,split:true},treasury,read,reserve)}
   catch(error){if(!(error instanceof Error)||error.message!=='cash-insufficient')throw error}
  }
  return {state:'insufficient'}
 }
 const split=b.split===true
 const domain=b.domain
 check(!split||domain===26)
 check(domain===6||(domain===26&&arcEnabled))
 const chain=domain===6?'base':'arc'
 async function current(){
  const service=await read()
  serviceTerms(owner,service,treasury)
  return {owner,state:'review',kind:service.kind,destinationDomain:6,...serviceDetails(service)}
 }
 const order=await current()
 const known=await journal.lookup(owner,order.payment)
 check(!known)
 const auth=multiAuthorization({pilotOwner:owner,servicePayment:true,serviceSplit:split,sendOnly:true,sourceDomain:domain,
   secret:await cashReviewKey(),readLink:readCircleLink,clients:{base:clients.base,arc:clients.arc},request:fetch,journal,
   readPayment:current,
   readWallet:async(_,id,network=chain)=>{
     check(typeof b.userToken==='string'&&b.userToken)
     return (await import('../circle-solana-email.js')).readCircleUserWallet(b.userToken,network,id)
   },
   authorize:async()=>{
     check(typeof b.approval==='string'&&await consumePocketPaymentApproval(b.approval,owner))
     await reserve({revision:order.revision,domain,...(split?{split:true as const}:{}),authorizedAt:Date.now()})
     return true
   }})
 if(b.action==='cash-prepare'){
  const prepared=await auth.prepare(owner,order.payment)
  if(split)check(prepared.legs.length===2&&[26,6].every(d=>prepared.legs.some(l=>l.domain===d)))
  else check(prepared.legs.length===1&&prepared.legs[0].domain===domain)
  const reviewed=await read()
  check(serviceDetails(reviewed).revision===order.revision)
  const {subtotal,platform}=serviceTerms(owner,reviewed,treasury)
  return {...prepared,domain,...(split?{split:true}:{}),subtotal:String(subtotal),fee:String(platform+BigInt(prepared.estimatedFee)),
   total:String(BigInt(order.total)+BigInt(prepared.estimatedFee)),currency:'USDC',decimals:6}
 }
 check(b.action==='cash-confirm'&&typeof b.token==='string')
 check(typeof b.signature==='string'&&/^0x(?:[a-f0-9]{2}){1,8192}$/.test(b.signature))
 const result=await auth.confirm(owner,order.payment,b.token,[{domain,signature:b.signature}])
 // The journal lease serializes this bounded wake-up with background recovery.
 // It only reads settlement proofs and never calls confirm again.
 if(result.state==='checking'&&earlyServiceReceipt(owner,order.payment)){
  const base=clients.base
  const observe=async()=>{
   for(let i=0;i<4;i++){
    const scan=await journal.drain(base,clients.arc,undefined,{owner,payment:order.payment})
    if(scan.funded && order.kind==='bill')await handoffBills(order.payment)
    if(!scan.retryMs||scan.funded||i===3)break
    await new Promise(resolve=>setTimeout(resolve,scan.retryMs!+100))
   }
  }
  void observe().catch(()=>console.warn('[gateway] service observation deferred'))
 }
 return {state:result.state==='busy'?'busy':'checking'}
}

// Durable handoff after verified delivery, even if the phone disconnected.
let lastBillCheck=0
// A legacy execution may already be marked expired. Recover submitted refunds
// independently of that queue, using only existing Circle transaction IDs.
export async function pendingRefundIds(storeKey:string,query=queryDurablePostgres){
 const {rows}=await query<{id:string}>(`SELECT b.key AS id FROM render_durable_kv r
   CROSS JOIN LATERAL jsonb_each(r.value->'intents') b
   WHERE r.store_key=$1 AND b.value->>'state'='refund_submitted'
    AND b.value->'serviceCash'->>'revision' IS NOT NULL
    AND coalesce(b.value->>'refundCircleTransactionId','')<>''
    AND (b.value->>'updatedAt')::bigint < extract(epoch FROM now())*1000-60000
   ORDER BY (b.value->>'updatedAt')::bigint LIMIT 4`,[storeKey])
 return rows.map(row=>row.id)
}
let lastRefundScan=0
async function recoverSubmittedRefunds(){
 if(Date.now()-lastRefundScan<60000)return
 lastRefundScan=Date.now()
 const {readVtpassPhase0Config}=await import('../vtpass-config.js')
 const config=readVtpassPhase0Config()
 if(config.environment!=='live'||!config.refundsReady)return
 for(const id of await pendingRefundIds(config.storeKey)){
  const {reconcileSubmittedPocketBillRefund}=await import('./bills-refunds.js')
  await reconcileSubmittedPocketBillRefund(id).catch(()=>console.warn('[gateway] refund check deferred'))
 }
}
export async function recoverServiceBills(){
 if(Date.now()-lastBillCheck<15000)return
 lastBillCheck=Date.now()
 void recoverSubmittedRefunds().catch(()=>console.warn('[gateway] refund scan deferred'))
 await handoffBills()
}

async function handoffBills(payment?:string){
 const rows=await claimBillHandoffs(queryDurablePostgres,payment)
 for(const row of rows){
  try{
   const {reconcilePocketBillExecutionByResource}=await import('./bills.js')
   const {intent}=await reconcilePocketBillExecutionByResource(row.payment.slice('service:bill:'.length))
   if(intent.state==='awaiting_payment'||intent.state==='payment_confirmed')continue
   await queryDurablePostgres("UPDATE pocket_gateway_multi_v1 SET proofs=jsonb_set(proofs,'{0,serviceDone}','true'::jsonb) WHERE claim=$1",[row.claim])
  }catch{console.warn('[gateway] bill handoff deferred')}
 }
}

export async function claimBillHandoffs(query=queryDurablePostgres,payment?:string){
 const {rows}=await query<{payment:string;claim:string}>(`UPDATE pocket_gateway_multi_v1
  SET proofs=jsonb_set(proofs,'{0,serviceCheck}',to_jsonb(extract(epoch from now())::bigint))
  WHERE claim IN (SELECT claim FROM pocket_gateway_multi_v1
   WHERE payment LIKE 'service:bill:%' AND transactions IS NOT NULL AND ($2::text IS NULL OR payment=$2)
   AND (due IS NULL OR ($1::boolean AND proofs->0->>'serviceObserved'='true' AND dispatched>now()-interval '15 minutes'))
   AND proofs->0->>'serviceDone' IS NULL
   AND coalesce((proofs->0->>'serviceCheck')::bigint,0)<extract(epoch from now())-60
   ORDER BY coalesce((proofs->0->>'serviceCheck')::bigint,0),dispatched LIMIT 4 FOR UPDATE SKIP LOCKED)
  RETURNING payment,claim`,[process.env.POCKET_SERVICE_FAST_RECEIPTS!=='false',payment??null])
 return rows
}
