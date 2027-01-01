import {randomUUID} from 'node:crypto'
import {getAddress,formatUnits} from 'viem'
import {checkoutFeeBps,checkoutTreasury} from '../../src/lib/platformFees.js'
import {validatePayerCheckoutFees} from '../../src/lib/payerCheckoutFees.js'
import {estimateCheckoutBatch,linkedSources} from '../pocket/gateway-unified.js'
import {transferHash} from '../pocket/gateway-delivery.mjs'
import type {MarketplaceCheckoutBinding} from './checkout-collections.js'

type ReviewDeps={
 enabled:boolean
 open:(projectId:string,paymentId:string,checkoutId:string)=>Promise<MarketplaceCheckoutBinding & {merchantName:string}>
 links?:typeof linkedSources
 request?:typeof fetch
}
// Internal preparation only. Owner comes from the authenticated Pocket session.
// Only the review is suitable for display. No payment or reservation is made.
export function marketplaceGatewayReview(d:ReviewDeps){
 return async function prepare(owner:string,projectId:string,paymentId:string,checkoutId:string){
  if(!d.enabled||!owner.trim())throw Error('Pocket Cash checkout is unavailable.')
  const binding=await d.open(projectId,paymentId,checkoutId)
  const {sources,base}=await (d.links??linkedSources)(owner)
  if(!base)throw Error('A linked Base refund wallet is required.')
  const refundWallet=getAddress(base.depositor)
  const routing={businessRevenueVersion:1,feeRoutingVersion:2} as const
  const principal=BigInt(binding.amountUnits)
  const fee=principal*BigInt(checkoutFeeBps(routing))/10000n
  if(fee<=0n)throw Error('Payment is too small for Business checkout.')
  const treasury=checkoutTreasury(routing)
  const legs=[{recipient:binding.holdingAddress,units:principal},{recipient:treasury,units:fee}]
  // One source per approval. Never mix unrelated depositors or count pending funds.
  const eligible=sources.filter(s=>(s.domain===26||s.domain===6)&&getAddress(s.depositor)===refundWallet)
   .sort((a,b)=>b.domain-a.domain)
  for(const source of eligible){
   const quote=await estimateCheckoutBatch(source,legs,d.request)
   if(quote.pending||quote.available<quote.maxDebit)continue
   const current=await d.open(projectId,paymentId,checkoutId)
   if(JSON.stringify(binding)!==JSON.stringify(current))throw Error('Marketplace checkout changed.')
   const quoteId='mp_'+randomUUID()
   const fees=validatePayerCheckoutFees(formatUnits(principal,6),{...routing,quoteId,treasuryAddress:treasury,
    platformFeeUnits:String(fee),networkFeeUnits:'0',treasuryUnits:String(fee),totalUnits:String(quote.credit)})
   const review={quoteId,checkoutId,merchantName:binding.merchantName,amountUnits:String(principal),feeUnits:String(fee+quote.cost),
    totalUnits:String(quote.credit+quote.cost),maxDebitUnits:String(quote.maxDebit),expiresAt:binding.expiresAt}
   return {review,authorization:{binding,owner,fees,refundWallet,intents:quote.intents,
    legs:legs.map((l,i)=>({recipient:l.recipient,units:String(l.units),domain:source.domain,hash:transferHash(quote.intents[i].spec)}))}}
  }
  throw Error('No single eligible Pocket Cash source can cover this payment yet.')
 }
}
