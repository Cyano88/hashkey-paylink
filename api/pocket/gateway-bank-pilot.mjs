
import {parseUnits,isAddress,padHex} from 'viem'
import {sendPocketPush} from './push-devices.js'
import {pocketMoneyNotification} from '../../src/pocket/lib/pocketMoneyNotification.js'
import {bankCashAmounts} from './gateway-bank-history.js'
import {directBankGateway} from './gateway-bank-direct.mjs'
import {validBankQuote} from './gateway-multi.mjs'
import {cashReviewKey} from './gateway-send.js'
import {readCircleLink} from '../privy-circle-link.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {readCircleUserWallet} from '../circle-solana-email.js'
import {reservePocketBankAllowance} from './transfer-allowance.js'
import {getPaycrestPosOrder,readPaycrestOrderSnapshot,recordGatewayBankHandoff,recordGatewayBankSettlement,markPaycrestPosPayment} from '../paycrest-pos.js'
import {paymentExecutionRepository as executions} from './payment-execution-intents.js'
import {bankGatewayRuntime} from './gateway-review.js'

function check(v){if(!v)throw Object.assign(Error('Pocket Cash bank transfer unavailable.'),{status:409})}
// The caller supplies the verified Privy subject. Order ownership and payment
// approval are checked separately at review and dispatch.
export function bankTransfersEnabled(owner){
 return typeof owner==='string'&&owner.trim().length>0&&process.env.POCKET_BANK_GATEWAY_PILOT!=='false'
}
export async function bankCashAvailability(owner, runtime=bankGatewayRuntime){
 if(!bankTransfersEnabled(owner))return {enabled:false,reason:'offline'}
 const rt=runtime()
 if(!rt.ready)return {enabled:false,reason:'offline'}
 if(await rt.journal.bankUsed(owner))return {enabled:false,reason:'pending'}
 return {enabled:true}
}
export async function bankCashAvailable(owner){
 return (await bankCashAvailability(owner)).enabled
}

export function bankSnapshot(order){
 const a=order.raw?.providerAccount??order.raw?.provider_account
 check(order.source==='bank-withdraw'&&a?.currency==='USDC'&&a.network==='base'&&!a.memo&&isAddress(order.receive_address)&&
  (a.receiveAddress??a.receive_address)?.toLowerCase()===order.receive_address.toLowerCase())
 const credit=parseUnits(order.amount_usdc,6)
 const principal=parseUnits(order.raw.amount,6)
 check(credit>0n&&credit<=BigInt(Number.MAX_SAFE_INTEGER)&&principal>0n&&principal<=credit&&credit===parseUnits(a.amountToTransfer??a.amount_to_transfer,6))
 const until=a.validUntil??a.valid_until
 check(Number.isFinite(Date.parse(until)))
 return {funding:'gateway-direct',bankReceive:order.receive_address,bankRefund:order.refund_address,bankExpiry:until,bankPrincipal:String(principal)}
}

async function owned(owner,id){
 const [execution,stored]=await Promise.all([executions.findByResource(owner,id,'bank_payout'),getPaycrestPosOrder(id)])
 const m=execution?.metadata
 check(execution?.ownerId===owner&&m?.funding==='gateway-direct'&&stored?.source==='bank-withdraw'&&stored.intent_id===id&&
  stored.paycrest_order_id===execution.providerReference&&stored.receive_address===m.bankReceive&&stored.refund_address===m.bankRefund)
 const order={...stored,raw:{providerAccount:{network:'base',currency:'USDC',receiveAddress:m.bankReceive,amountToTransfer:execution.amount,validUntil:m.bankExpiry}}}
 return {execution,order}
}
function service(owner,id,chain,body,snapshot,secret){
 const rt=bankGatewayRuntime(),domain=chain==='arc'?26:6
 const {execution,order}=snapshot
 // Only the read-only review shares its verified snapshot. Confirmation re-reads
 // the order at authorization and again immediately before dispatch.
 const readOwned=body.action==='cashReview'?async(o,i)=>{check(o===owner&&i===id);return snapshot}:owned
 return directBankGateway(owner,id,domain,{
  ...rt,secret,request:fetch,readOwned,readLink:readCircleLink,
  readProviderDetail:readPaycrestOrderSnapshot,
  canAcceptMint:()=>rt.ready&&bankTransfersEnabled(owner)&&(domain===6||rt.arcEnabled)&&parseUnits(execution.amount,6)>0n,
  readWallet:(_,walletId)=>readCircleUserWallet(body.userToken,chain,walletId),
  recordBankFee:async bankGatewayFee=>{await executions.update({ownerId:owner,intentId:execution.id,metadata:{bankGatewayFee}})},
  authorize:async()=>{
   check(await consumePocketPaymentApproval(body.approval,owner))
   await reservePocketBankAllowance(owner,{id,amount:order.amount_ngn,currency:order.fiat_currency,usdc:order.amount_usdc,token:'USDC',providerOrderId:order.paycrest_order_id})
   return true
  }
 })
}
export function bankReviewResponse(order,execution,chain,q){
  check(q.legs.length===1&&validBankQuote(q))
  const {data,digest}=q.legs[0]
  check(isAddress(order.receive_address))
  const recipient=order.receive_address.toLowerCase()
  check(data.message.spec.destinationRecipient===padHex(recipient,{size:32}))
  return {payment:q.payment,recipient,credit:q.credit,principal:execution.metadata.bankPrincipal,
   sourceChain:chain,maxDebit:q.maxDebit,estimatedFee:q.estimatedFee,expiresAt:q.expiresAt,token:q.token,data,digest}
}
// Opt-in only. Never forward client actions, tokens or signatures into this path.
export async function includeBankReview(owner,order,source){
 if(source!=='arc'&&source!=='base')return order
 try{
  const cashReview=await directAction(owner,{action:'cashReview',intent_id:order.intentId,sourceChain:source})
  return {...order,cashReview}
 }catch(error){
  return {...order,cashReviewError:error instanceof Error&&error.message==='cash-insufficient'?'low':'review'}
 }
}
export async function directAction(owner,body){
 const id=body.intent_id,chain=body.sourceChain
 check(typeof id==='string'&&id.length>0&&id.length<160)
 if(body.action==='cashStatus')return reconcileDirect(owner,id)
 check(['base','arc'].includes(chain))
 const [snapshot,secret,available]=await Promise.all([owned(owner,id),cashReviewKey(),bankCashAvailable(owner)])
 check(available)
 const svc=service(owner,id,chain,body,snapshot,secret)
 if(body.action==='cashReview'){
  const {order,execution}=snapshot
  const q=await svc.review()
  return bankReviewResponse(order,execution,chain,q)
 }
 check(body.action==='cashConfirm'&&body.userToken&&body.approval&&body.signature&&body.token)
 return svc.confirm(body.token,body.signature)
}
// Called only after both the provider settlement and matching mint are durable.
// The journal independently retains the finalized-block check.
export async function closeDeliveredBank(repository,execution,tx){
 check(execution.kind==='bank_payout'&&execution.metadata?.funding==='gateway-direct'&&/^0x[a-f0-9]{64}$/.test(tx))
 let e=execution
 const update=state=>repository.update({ownerId:e.ownerId,intentId:e.id,expectedState:e.state,state,transactionHash:tx})
 if(e.state==='authorized'&&!e.transactionHash)e=await update('submitted')
 check(e.transactionHash===tx)
 if(e.state==='submitted'||e.state==='processing')e=await update('completed')
 check(e.state==='completed')
 return e
}
function bankReceipt(id,original,order,txHash){
  return {eventId:'ngpos-'+order.merchant_id,merchantId:order.merchant_id,bankOrderId:order.paycrest_order_id,
   ...bankCashAmounts(original,order.amount_usdc),
   txHash,amount:order.amount_usdc,fiatCurrency:order.fiat_currency,amountNgn:order.amount_ngn,bankName:order.bank_name,bankLast4:order.bank_last4,
   accountName:order.bank_account_name,providerReference:id,ts:original.createdAt}
}
function sentReceipt(id,execution,order,txHash){
 check(/^0x[a-f0-9]{64}$/.test(txHash)&&(!execution.transactionHash||execution.transactionHash===txHash))
 return {state:'checking',depositObserved:true,handoffVerified:true,receipt:bankReceipt(id,execution,order,txHash)}
}
async function paidReceipt(id,execution,order,txHash){
 const original=execution
 if(execution.state!=='completed'){
  // A failed write leaves the execution in the existing retry queue. Never resend funds.
  execution=await closeDeliveredBank(executions,execution,txHash).catch(()=>console.warn('[gateway] bank ledger update deferred'))
 }
  const receipt=bankReceipt(id,original,order,txHash)
  // Settlement is durable. A notification outage must never delay a receipt or retry a payout.
  if(execution?.state==='completed'&&execution.transactionHash===txHash&&execution.providerReference===receipt.bankOrderId){
   void notifyDeliveredBank(execution,receipt).catch(()=>console.warn('[gateway] bank push deferred'))
  }
  return {state:'settled',receipt}
}
async function notifyDeliveredBank(execution,receipt){
 const notice=pocketMoneyNotification({...receipt,source:'bank-withdraw',direction:'out',bankSettlementStatus:'settled',statusUpdatedAt:execution.updatedAt})
 if(notice)await sendPocketPush(execution.ownerId,notice.eventId,notice)
}

// Coalesce simultaneous app and worker polls. No cached response can sign or submit.
const checks=new Map()
export function reconcileDirect(owner,id){
 const key=JSON.stringify([owner,id])
 if(checks.has(key))return checks.get(key)
 // Coalesce in-flight reads. Count the status request itself toward the cache interval.
 const started=Date.now()
 const pending=readStatus(owner,id).finally(()=>setTimeout(()=>checks.delete(key),Math.max(0,2000-(Date.now()-started))).unref())
 checks.set(key,pending)
 return pending
}
async function readStatus(owner,id){
 const snapshot=await owned(owner,id)
 const {execution,order}=snapshot
 const svc=directBankGateway(owner,id,6,{
  ...bankGatewayRuntime(),secret:await cashReviewKey(),request:fetch,
  readOwned:async()=>snapshot,readProviderDetail:readPaycrestOrderSnapshot
 })
 const r=await svc.status()
 if(r.state==='delivered')return paidReceipt(id,execution,order,r.tx)
 if(r.state==='unsubmitted'){
  if(Date.parse(order.valid_until)<=Date.now()&&execution.state==='authorized')await executions.update({ownerId:owner,intentId:execution.id,state:'expired',expectedState:'authorized'})
  return {state:Date.parse(order.valid_until)<=Date.now()?'unsubmitted-final':'unsubmitted'}
 }
 if(r.mintHash&&!order.funding_tx_hash){
  await markPaycrestPosPayment({id,txHash:r.mintHash,payerWallet:order.payer_wallet})
 }
 if(r.state==='checking'){
  const started=Date.now()
  let depositObserved=false
  const paid=await svc.paidBeforeFinality(()=>{depositObserved=true})
  if(!paid)return depositObserved?{state:'checking',depositObserved:true}:{state:'checking'}
  if(paid.state==='verify-refund'||paid.state==='needs-review')return {state:paid.state}
  if(paid.state==='handed-off'){
   if(!await recordGatewayBankHandoff(id,order.paycrest_order_id,paid.tx))return {state:'checking'}
   if(!order.gateway_handoff_tx)console.info('[bank-handoff-ms]',Date.now()-started)
   return sentReceipt(id,execution,order,paid.tx)
  }
  check(paid.state==='settled')
  await recordGatewayBankSettlement(id,paid.detail,paid.tx)
  await paid.afterSettlement()
  return paidReceipt(id,execution,order,paid.tx)
 }
 const current=await readPaycrestOrderSnapshot(order.paycrest_order_id)
 if(!current?.status)return {state:'checking'}
 const result=await directBankGateway(owner,id,6,{
  ...bankGatewayRuntime(),secret:await cashReviewKey(),request:fetch,
  readOwned:async()=>{const snapshot=await owned(owner,id);snapshot.order.status=current.status;return snapshot},
  readProviderDetail:async()=>current
 }).status()
 let e=execution
 const update=async(state,extra={})=>{e=await executions.update({ownerId:owner,intentId:e.id,expectedState:e.state,state,...extra})}
 if(e.state==='authorized'&&(r.mintHash||order.funding_tx_hash))await update('submitted',{transactionHash:r.mintHash||order.funding_tx_hash})
 if(result.state==='awaiting-provider'&&result.mintHash&&['pending','created','initiated','processing','deposited','fulfilling','fulfilled','validated','settling'].includes(current.status)){
  return sentReceipt(id,e,order,result.mintHash)
 }
 if(result.state==='settled'&&['submitted','completed'].includes(e.state)){
  await recordGatewayBankSettlement(id,current,e.transactionHash)
  if(e.state==='submitted')await update('completed')
 }
 if(result.state==='refunded'&&['authorized','submitted','processing'].includes(e.state))await update('failed',{failureCode:'PROVIDER_REFUNDED',metadata:{bankReturn:result.transaction}})
 if(result.state==='settled'&&e.state==='completed'){
  return paidReceipt(id,e,order,e.transactionHash)
 }
 return {state:result.state==='settled'?'checking':result.state,amountReturned:result.amountReturned}
}
