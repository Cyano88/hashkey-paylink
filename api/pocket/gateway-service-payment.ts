import {createHash} from 'node:crypto'
import {parseUnits} from 'viem'
import {readCircleLink} from '../privy-circle-link.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {cashReviewKey} from './gateway-send.js'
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
export async function serviceEvidence(service:Service,query=queryDurablePostgres){
 const cash=service.item.serviceCash
 const {payment,revision,recipient,total,expiresAt}=serviceDetails(service)
 check(cash&&cash.revision===revision&&cash.authorizedAt<expiresAt)
 const {rows}=await query<{tx:string;fee?:string}>(`SELECT transactions->>0 AS tx,proofs->0->>'serviceFee' AS fee FROM pocket_gateway_multi_v1
  WHERE owner=$1 AND payment=$2 AND dispatched IS NOT NULL AND due IS NULL AND total=$3
  AND jsonb_array_length(transactions)=1 AND jsonb_array_length(proofs)=1
  AND proofs->0->>'serviceRevision'=$4 AND proofs->0->>'recipient'=$5
  AND proofs->0->>'domain'=$6 AND (proofs->0->>'units')::bigint=$3
  AND dispatched<to_timestamp($7::double precision/1000)`,
  [service.item.ownerId,payment,total,revision,recipient,String(cash.domain),expiresAt])
 if(!rows.length)return null
 check(rows.length===1&&/^0x[a-f0-9]{64}$/.test(rows[0].tx))
 return rows[0]
}

// Absence is conclusive only after an authorization has reserved the order.
// Any dispatched record, including one with a lost HTTP response, prevents release.
export async function serviceNeverSent(service:Service,query=queryDurablePostgres){
 const cash=service.item.serviceCash
 const {payment,revision}=serviceDetails(service)
 check(cash&&cash.revision===revision&&service.item.state==='awaiting_payment'&&!service.item.txHash)
 const {rows}=await query("SELECT 1 FROM pocket_gateway_multi_v1 WHERE payment=$1 AND (dispatched IS NOT NULL OR expires>clock_timestamp())",[payment])
 return rows.length===0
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
  return {state:'insufficient'}
 }
 const domain=b.domain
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
 const auth=multiAuthorization({pilotOwner:owner,servicePayment:true,sendOnly:true,sourceDomain:domain,
   secret:await cashReviewKey(),readLink:readCircleLink,clients:{base:clients.base,arc:clients.arc},request:fetch,journal,
   readPayment:current,
   readWallet:async(_,id)=>{
     check(typeof b.userToken==='string'&&b.userToken)
     return (await import('../circle-solana-email.js')).readCircleUserWallet(b.userToken,chain,id)
   },
   authorize:async()=>{
     check(typeof b.approval==='string'&&await consumePocketPaymentApproval(b.approval,owner))
     await reserve({revision:order.revision,domain,authorizedAt:Date.now()})
     return true
   }})
 if(b.action==='cash-prepare'){
  const prepared=await auth.prepare(owner,order.payment)
  check(prepared.legs.length===1&&prepared.legs[0].domain===domain)
  const reviewed=await read()
  check(serviceDetails(reviewed).revision===order.revision)
  const {subtotal,platform}=serviceTerms(owner,reviewed,treasury)
  return {...prepared,domain,subtotal:String(subtotal),fee:String(platform+BigInt(prepared.estimatedFee)),
   total:String(BigInt(order.total)+BigInt(prepared.estimatedFee)),currency:'USDC',decimals:6}
 }
 check(b.action==='cash-confirm'&&typeof b.token==='string'&&typeof b.signature==='string'&&/^0x(?:[a-f0-9]{2}){1,8192}$/i.test(b.signature))
 const result=await auth.confirm(owner,order.payment,b.token,[{domain,signature:b.signature}])
 return {state:result.state==='busy'?'busy':'checking'}
}

// Durable handoff after verified delivery, even if the phone disconnected.
let lastBillCheck=0
export async function recoverServiceBills(){
 if(Date.now()-lastBillCheck<15000)return
 lastBillCheck=Date.now()
 const {rows}=await queryDurablePostgres<{payment:string;claim:string}>(`UPDATE pocket_gateway_multi_v1
  SET proofs=jsonb_set(proofs,'{0,serviceCheck}',to_jsonb(extract(epoch from now())::bigint))
  WHERE claim IN (SELECT claim FROM pocket_gateway_multi_v1
   WHERE payment LIKE 'service:bill:%' AND transactions IS NOT NULL AND due IS NULL
   AND proofs->0->>'serviceDone' IS NULL
   AND coalesce((proofs->0->>'serviceCheck')::bigint,0)<extract(epoch from now())-60
   ORDER BY coalesce((proofs->0->>'serviceCheck')::bigint,0),dispatched LIMIT 4 FOR UPDATE SKIP LOCKED)
  RETURNING payment,claim`)
 for(const row of rows){
  try{
   const {reconcilePocketBillExecutionByResource}=await import('./bills.js')
   await reconcilePocketBillExecutionByResource(row.payment.slice('service:bill:'.length))
   await queryDurablePostgres("UPDATE pocket_gateway_multi_v1 SET proofs=jsonb_set(proofs,'{0,serviceDone}','true'::jsonb) WHERE claim=$1",[row.claim])
  }catch{console.warn('[gateway] bill handoff deferred')}
 }
}
