import {verifyGatewayCollection} from './gateway-collection.js'
import type {PublicClient} from 'viem'
import {createHash} from 'node:crypto'
import {hashTypedData,getAddress,type TypedData} from 'viem'
import {isDeepStrictEqual} from 'node:util'
import {gatewayTypedData} from '../pocket/gateway-arc-spend.mjs'
import {transferHash} from '../pocket/gateway-delivery.mjs'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import type {marketplaceGatewayReview} from './gateway-review.js'
import type {MarketplaceCheckoutBinding,GatewayCheckoutLookup} from './checkout-collections.js'

type Prepare=ReturnType<typeof marketplaceGatewayReview>
type Quote=Awaited<ReturnType<Prepare>>
type Entry={quote:Quote;digest:string;until:number;state:'review'|'reserved'|'delivered';tx?:string;confirmedAt?:string}
type Storage={read:(key:string)=>Promise<Entry|undefined>;mutate:(key:string,fn:(old:Entry|undefined)=>Entry)=>Promise<Entry>}
const storage:Storage={read:key=>readDurableJson<Entry>(key),mutate:(key,fn)=>mutateDurableJson<Entry>(key,fn)}
function ensure(v:unknown):asserts v{if(!v)throw Error('Review this Marketplace payment again.')}
function key(id:string){
 ensure(/^chk_[a-zA-Z0-9]{8,40}$/.test(id))
 return 'pocket:marketplace:gateway:v1:'+id
}
function reviewKey(id:string,owner:string){
 ensure(typeof owner==='string'&&owner.trim())
 return key(id)+':review:'+createHash('sha256').update(owner).digest('hex')
}
function typed(q:Quote){
 const {intents,legs,refundWallet,binding,fees}=q.authorization
 ensure(intents.length===2&&legs.length===2&&legs[0].domain===legs[1].domain&&
  q.review.quoteId===fees.quoteId&&q.review.checkoutId===binding.checkoutId&&
  legs[0].recipient===binding.holdingAddress&&legs[0].units===binding.amountUnits&&
  legs[1].recipient===fees.treasuryAddress&&legs[1].units===fees.platformFeeUnits&&fees.networkFeeUnits==='0')
 let maximum=0n
 for(const [i,{spec,maxFee}] of intents.entries()){
  const leg=legs[i]
  ensure(transferHash(spec)===leg.hash&&spec.sourceDomain===leg.domain&&spec.destinationDomain===6&&
   spec.value===leg.units&&spec.destinationRecipient==='0x'+leg.recipient.slice(2).toLowerCase().padStart(64,'0')&&
   spec.sourceSigner===spec.sourceDepositor&&spec.sourceSigner==='0x'+getAddress(refundWallet).slice(2).toLowerCase().padStart(64,'0'))
  maximum+=BigInt(maxFee)+BigInt(spec.value)
 }
 ensure(String(maximum)===q.review.maxDebitUnits&&binding.amountUnits===q.review.amountUnits&&
  BigInt(q.review.totalUnits)===BigInt(binding.amountUnits)+BigInt(q.review.feeUnits)&&BigInt(q.review.totalUnits)<=maximum)
 const {domain,types}=gatewayTypedData(intents[0]).data
 const data={domain,types:{...types,BurnIntentSet:[{name:'intents',type:'BurnIntent[]'}]},primaryType:'BurnIntentSet' as const,message:{intents}}
 return {data,digest:hashTypedData<TypedData,'BurnIntentSet'>(data)}
}

// This journal is internal. Neither a signature nor a user token is persisted.
// A reserved entry never expires into another charge. Reconcile it by its original hashes.
export function gatewayJournal(d:{prepare:Prepare;open:(projectId:string,paymentId:string,checkoutId:string)=>Promise<Quote['authorization']['binding']>;now:()=>number;store?:Storage}){
 const db=d.store??storage
 async function fresh(entry:Entry,owner:string){
  const {binding:b,owner:saved}=entry.quote.authorization
  ensure(owner===saved&&entry.state==='review'&&d.now()<entry.until)
  ensure(isDeepStrictEqual(await d.open(b.projectId,b.paymentId,b.checkoutId),b))
  ensure(d.now()<entry.until)
 }
 async function review(...args:Parameters<Prepare>){
  const [owner,project,payment,id]=args
  const k=reviewKey(id,owner)
  const [prior,locked]=await Promise.all([db.read(k),db.read(key(id))])
  if(locked)throw Error('This checkout already has a payment in progress.')
  if(prior&&prior.until>d.now()){
   const b=prior.quote.authorization.binding
   ensure(b.projectId===project&&b.paymentId===payment&&b.checkoutId===id)
   await fresh(prior,owner)
   return {...prior.quote.review,reviewUntil:prior.until}
  }
  const quote=await d.prepare(...args)
  const {digest}=typed(quote)
  const until=Math.min(Date.parse(quote.review.expiresAt),d.now()+60000)
  const saved=await db.mutate(k,old=>{
   const now=d.now()
   ensure(now<until)
   if(old){
    ensure(old.state==='review')
    if(old.until>now){
     ensure(old.quote.authorization.owner===owner&&isDeepStrictEqual(old.quote.authorization.binding,quote.authorization.binding))
     return old
    }
   }
   return {quote,digest,until,state:'review'}
  })
  return {...saved.quote.review,reviewUntil:saved.until}
 }
 async function signing(owner:string,id:string,quoteId:string){
  const [entry,locked]=await Promise.all([db.read(reviewKey(id,owner)),db.read(key(id))])
  ensure(!locked)
  ensure(entry&&entry.quote.review.quoteId===quoteId)
  await fresh(entry,owner)
  const payload=typed(entry.quote)
  ensure(payload.digest===entry.digest)
  ensure(!await db.read(key(id))&&d.now()<entry.until)
  return {...payload,review:entry.quote.review,until:entry.until}
 }
 // Called only after a trusted source-wallet verifier accepts this exact digest.
 async function reserve(owner:string,id:string,quoteId:string,verify:(digest:string,domain:number,wallet:string)=>Promise<boolean>){
  const k=key(id),entry=await db.read(reviewKey(id,owner))
  ensure(entry&&entry.quote.review.quoteId===quoteId&&entry.quote.authorization.owner===owner)
  const a=entry.quote.authorization
  ensure(entry.state==='review'&&d.now()<entry.until&&typed(entry.quote).digest===entry.digest)
  ensure(await verify(entry.digest,a.legs[0].domain,a.refundWallet))
  await fresh(entry,owner)
  return db.mutate(k,old=>{
   ensure(!old&&d.now()<entry.until)
   return {...entry,state:'reserved'}
  })
 }
 // Server-only delivery association. The collection verifier still requires
 // both Base mint events, matching attestation hashes and chain finality.
 async function associate(id:string,digest:string,tx:string,chain:Pick<PublicClient,'getChainId'|'getBlock'|'getTransactionReceipt'>){
  ensure(/^0x[0-9a-f]{64}$/.test(tx)&&!/^0x0+$/.test(tx))
  const row=await db.read(key(id))
  ensure(row&&row.digest===digest&&typed(row.quote).digest===digest)
  if(row.state==='delivered'){ensure(row.tx===tx);return}
  ensure(row.state==='reserved'&&await chain.getChainId()===8453)
  const {binding:b,fees,legs,refundWallet}=row.quote.authorization
  ensure(b.checkoutId===id)
  const receipt=await chain.getTransactionReceipt({hash:tx as `0x${string}`})
  const {projectId,paymentId,holdingAddress,amountUnits}=b
  verifyGatewayCollection({checkoutId:id,projectId,paymentId,quoteId:fees.quoteId,refundWallet,transactionHash:tx,
   legs:legs.map(l=>{ensure(l.domain===6||l.domain===26);return {...l,domain:l.domain}})},
   {sessionId:id,projectId,paymentId,holdingAddress,amountUnits,payerWallet:refundWallet,payerFees:fees,transactionHash:tx},
   receipt,[{recipient:fees.treasuryAddress,units:BigInt(fees.platformFeeUnits)}])
  const [block,finalized]=await Promise.all([chain.getBlock({blockNumber:receipt.blockNumber}),chain.getBlock({blockTag:'finalized'})])
  ensure(block.number===receipt.blockNumber&&block.hash&&block.hash===receipt.blockHash&&
   finalized.number!==null&&finalized.number>=receipt.blockNumber&&
   block.timestamp>=BigInt(Math.ceil(b.boundAt/1000))&&block.timestamp<=BigInt(Math.floor(Date.parse(b.expiresAt)/1000)))
  await db.mutate(key(id),old=>{
   ensure(old&&old.digest===digest&&isDeepStrictEqual(row.quote,old.quote)&&(old.state==='reserved'||old.state==='delivered'&&old.tx===tx))
   return {...old,state:'delivered',tx,confirmedAt:new Date(Number(block.timestamp)*1000).toISOString()}
  })
 }
 const lookup:GatewayCheckoutLookup=async(b:MarketplaceCheckoutBinding)=>{
  const entry=await db.read(key(b.checkoutId))
  if(!entry||entry.state==='review')return null
  const {binding,fees,legs,refundWallet}=entry.quote.authorization
  const {merchantName,...original}=binding
  ensure(entry.state==='delivered'&&entry.tx&&isDeepStrictEqual(original,b)&&typed(entry.quote).digest===entry.digest)
  return {checkoutIntegrity:b.checkoutIntegrity,fees,plan:{projectId:b.projectId,paymentId:b.paymentId,checkoutId:b.checkoutId,
   quoteId:fees.quoteId,refundWallet,transactionHash:entry.tx,legs:legs.map(l=>{
    ensure(l.domain===6||l.domain===26)
    return {...l,domain:l.domain}
   })}}
 }
 async function reserved(id:string){
  const entry=await db.read(key(id))
  if(!entry||entry.state==='review')return
  ensure(entry.quote.authorization.binding.checkoutId===id&&typed(entry.quote).digest===entry.digest)
  return entry
 }
 return {review,signing,reserve,associate,lookup,reserved}
}

// Reconstruct the hosted payment only from the server's finalized delivery.
// This function never accepts a transaction, fee, amount or payer from a client.
export async function deliveredGatewayPayment(id:string){
 const row=await storage.read(key(id))
 ensure(row&&row.state==='delivered'&&row.tx&&row.confirmedAt&&typed(row.quote).digest===row.digest)
 const {binding,refundWallet,fees}=row.quote.authorization
 ensure(binding.checkoutId===id)
 return {binding,txHash:row.tx,payer:refundWallet,payerFees:fees,confirmedAt:row.confirmedAt}
}
