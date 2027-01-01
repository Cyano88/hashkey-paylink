import {createPublicClient,formatUnits,http,parseAbiItem,type Hex} from 'viem'
import {createMarketplaceApplication,marketplaceStorage} from '../marketplace/application.js'
import {createMarketplaceCollectionRuntime} from '../marketplace/runtime.js'
import {settleGatewayCheckout} from '../hosted-checkouts.js'
import {readUnifiedXPayStore} from './unified-xpay-store.js'
import {cashRoute,orderFor,type XPayOrder} from './xpay-cash.js'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {requirePocketBasicKyc} from './kyc-level.js'

const event=parseAbiItem('event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)')
const key=(id:string)=>'pocket:xpay-dispatch:v1:'+id
type Dispatch={start:string;digest:string;done?:boolean;needsReview?:boolean}
function check(ok:unknown):asserts ok{if(!ok)throw Object.assign(Error('Review this payment again.'),{status:409})}
function context(){
 const env=process.env
 check(env.PRIVATE_RPC_URL&&env.XPAY_GATEWAY_DELIVERY_ENABLED==='true')
 const chain=createPublicClient({transport:http(env.PRIVATE_RPC_URL,{retryCount:0,timeout:7000})})
 const runtime=createMarketplaceCollectionRuntime({env,chain})
 return {chain,runtime}
}
async function current(order:XPayOrder){
 const terminal=(await readUnifiedXPayStore()).checkouts.find(t=>t.id===order.terminalId)
 check(terminal&&!terminal.deletedAt&&terminal.owner===order.merchant&&terminal.cashAccount?.projectId===order.projectId&&(terminal.version||0)===order.version)
 return cashRoute(terminal)
}
// Only a successful reservation may submit. Never persist or retry a signature.
export async function dispatchOnce(approval:{request:unknown;until:number},request=fetch){
 if(Date.now()>=approval.until)return
 const response=await request('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{
  method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},
  signal:AbortSignal.timeout(12000),body:JSON.stringify(approval.request)
 })
 await response.body?.cancel()
 if(!response.ok)throw Error("Gateway delivery not confirmed.")
}
export async function xpayPayment(owner:string,body:Record<string,string>,paymentApproval:string){
 const {action,checkoutId:id,quoteId,userToken,signature}=body
 const order=await orderFor(id)
 check(order&&order.checkoutId===id&&order.payer===owner&&owner!==order.merchant)
 if(action==='cash-status'){
  const state=await readDurableJson<Dispatch>(key(id))
  if(state&&!state.done){
   const funded=(await marketplaceStorage.read())?.books.find(b=>b.plan.projectId===order.projectId&&b.plan.paymentId===order.paymentId&&b.collectionCheckout?.checkoutId===id)
   if(funded?.fundingEvidence&&funded.collectionProof?.session.sessionId===id&&funded.balances.length&&funded.balances.every(b=>b.pending==='0'&&b.refunded==='0'))return {ok:true,state:'paid'}
  }
  return {ok:true,state:state?.done?'paid':state?'processing':'unsubmitted'}
 }
 await Promise.all([current(order),requirePocketBasicKyc(owner)])
 const {runtime,chain}=context()
 const {projectId,paymentId}=order
 const b=await runtime.openCash(projectId,paymentId,id)
 if(action==='cash-review'){
  const review=await runtime.prepareCashReview(owner,projectId,paymentId,id)
  return {ok:true,review,checkout:{id,recipient:b.holdingAddress,amountUnits:b.amountUnits,merchantName:b.merchantName,expiresAt:b.expiresAt}}
 }
 if(action==='cash-signing'){
  const signing=await runtime.prepareCashSigning(owner,id,quoteId)
  return {ok:true,signing,source:signing.data.message.intents[0].spec.sourceDomain===26?'arc':'base'}
 }
 check(action==='cash-submit'&&paymentApproval&&typeof userToken==='string'&&typeof signature==='string')
 const start=await chain.getBlockNumber({cacheTime:0})
 const approved=await runtime.verifyCashApproval(owner,{checkoutId:id,quoteId,userToken,signature,paymentApproval})
 await mutateDurableJson<Dispatch>(key(id),old=>{check(!old);return {start:String(start),digest:approved.digest}})
 // A timeout can occur after provider acceptance. Only canonical mint evidence
 // can advance the receipt. A submitted signature is never requested again.
 try{await dispatchOnce(approved)}catch{/* the observer owns reconciliation */}
 void import('../marketplace/collection-observer.js').then(m=>m.wakeMarketplaceCollectionObserver()).catch(()=>{})
 return {ok:true,state:'processing'}
}
// Called only by the server collection observer, including after a restart.
export async function reconcileXPay(id:string){
 const order=await orderFor(id)
 if(!order)return 'unrelated'
 const dispatch=await readDurableJson<Dispatch>(key(id))
 if(!dispatch)return
 if(dispatch.done||dispatch.needsReview)return 'complete'
 const {runtime,chain}=context()
 const row=await runtime.reservedCash(id)
 check(row&&row.digest===dispatch.digest)
 const {binding,owner,legs}=row.quote.authorization
 const {projectId,paymentId}=order
 check(binding.projectId===projectId&&binding.paymentId===paymentId&&owner===order.payer)
 let tx=row.tx as Hex|undefined
 if(!tx){
  const fromBlock=BigInt(dispatch.start)
  const height=await chain.getBlock({blockTag:'finalized'})
  if(height.number===null||height.number<fromBlock)return
  const toBlock=height.number>fromBlock+999n?fromBlock+999n:height.number
  const logs=await chain.getLogs({address:'0x2222222d7164433c4c09b0b0d809a9b52c04c205',event,args:{transferSpecHash:legs[0].hash as Hex},fromBlock,toBlock})
  if(!logs.length){
   const timedOut=toBlock===height.number&&Number(height.timestamp)*1000>Date.parse(binding.expiresAt)+300000
   await mutateDurableJson<Dispatch>(key(id),old=>{
    check(old&&old.digest===dispatch.digest)
    if(old.done||old.start!==dispatch.start)return old
    return {...old,start:String(toBlock+1n),needsReview:timedOut}
   })
   if(timedOut)console.warn('[xpay] Unconfirmed Gateway payment requires review',id)
   return
  }
  check(logs.length===1&&!logs[0].removed&&logs[0].transactionHash)
  tx=logs[0].transactionHash
  await runtime.reconcileCashDelivery(id,dispatch.digest,tx)
 }
 await settleGatewayCheckout(id)
 const book=(await marketplaceStorage.read())?.books.find(b=>b.plan.projectId===projectId&&b.plan.paymentId===paymentId)
 check(book?.collectionCheckout?.checkoutId===id)
 const verified=book.fundingEvidence?book:await runtime.syncCollection(projectId,paymentId)
 check(verified.fundingEvidence&&verified.collectionProof?.session.transactionHash===tx)
 const {token}=await current(order)
 await createMarketplaceApplication().release(token,'release_'+paymentId,{paymentId,businessReference:order.terminalId,
  releases:verified.plan.allocations.map(a=>({allocationId:a.id,amount:formatUnits(BigInt(a.amountUnits),6)}))})
 await mutateDurableJson<Dispatch>(key(id),old=>{check(old?.digest===dispatch.digest);return {...dispatch,done:true}})
 return 'complete'
}
