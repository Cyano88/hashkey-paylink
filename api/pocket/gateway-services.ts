import {parseUnits,isAddress,zeroAddress} from 'viem'
import type {PocketBillsIntent} from './bills-store.js'
import type {EsimIntent} from './esim-orders.js'
import {linkedSources,serviceEstimate} from './gateway-unified.js'

export type Service = {kind:'bill';item:PocketBillsIntent}|{kind:'esim';item:EsimIntent}
function requireValid(ok:unknown):asserts ok {
 if(!ok)throw Error('Payment quote unavailable.')
}
function units(s:string){
 requireValid(typeof s==='string'&&/^\d{1,12}(?:\.\d{1,6})?$/.test(s))
 return parseUnits(s,6)
}

export type ServiceReservation={revision:string; authorizedAt:number; domain:6|26; split?:true}
export function serviceTerms(owner:string,service:Service,treasury:string,now=Date.now()){
// The caller supplies an authenticated owner's stored order and server configuration.
// Quoting does not reserve money, authorize a transfer or trigger fulfilment.

 const {item}=service
 requireValid(owner&&item.ownerId===owner&&item.id&&item.state==='quoted'&&!item.txHash&&
   item.network==='base'&&isAddress(treasury)&&treasury!==zeroAddress)
 const bill=service.kind==='bill'?service.item:null
 const esim=service.kind==='esim'?service.item:null
 if(bill)requireValid((bill.asset??'USDC')==='USDC'&&!bill.submittedTxHash&&!bill.paymentAmountUsdc)
 if(esim)requireValid(esim.asset==='USDC'&&esim.price.currency==='USD'&&!esim.challengeId&&
   !esim.feeQuoteToken&&!esim.transactionId&&!esim.paymentKey&&!esim.attemptedAt&&!esim.orderNo)
 const recipient=bill?bill.treasuryAddress:esim!.treasury
 const payer=bill?bill.payerWallet:esim!.payer
 const expiresAt=bill?bill.quoteExpiresAt:esim!.expiresAt
 requireValid(recipient.toLowerCase()===treasury.toLowerCase()&&isAddress(payer)&&payer!==zeroAddress&&
   Number.isSafeInteger(expiresAt)&&expiresAt>now)
 const subtotal=units(bill?bill.billAmountUsdc!:esim!.price.subtotal)
 const platform=units(bill?bill.platformFeeUsdc!:esim!.price.platformFee)
 const amount=units(bill?bill.amountUsdc:esim!.price.total)
 requireValid(subtotal>0n&&amount===subtotal+platform)
 return {subtotal,amount,platform,payer,expiresAt}
}

export async function reviewServiceCash(owner:string,service:Service,treasury:string,
 deps={links:linkedSources,estimate:serviceEstimate,now:Date.now}){
 const {item}=service
 const {subtotal,amount,platform,payer,expiresAt}=serviceTerms(owner,service,treasury,deps.now())
 const {sources,base}=await deps.links(owner)
 requireValid(base&&base.depositor.toLowerCase()===payer.toLowerCase())
 const result=await deps.estimate(sources,service.kind==='bill'?'gateway-bill':'gateway-esim',String(amount),treasury)
 requireValid(expiresAt>deps.now())
 if(result.state!=='estimate')return {state:result.state,reviewOnly:true}
 const gateway=BigInt(result.estimatedFee)
 requireValid(result.credit===String(amount)&&gateway>=0n&&BigInt(result.maxDebit)>=amount+gateway)
 return {state:'estimate',reviewOnly:true,id:item.id,expiresAt,currency:'USDC',decimals:6,
   subtotal:String(subtotal),fee:String(platform+gateway),total:String(amount+gateway),maxDebit:result.maxDebit}
}
