import {pocketExchangeNotification} from './pocketExchangeNotification'
import { formatStockQuantity } from './pocketStockDisplay'
import type { PocketActivityRow } from '../models/pocketActivity'
import { isIncomingPosPayment } from './pocketPurchaseKind'
export type PocketMoneyNotice = { cashCredit?:string; eventId:string; title:string; body:string; path:string; tag:string; occurredAt:number }
const labels:Record<string,string>={base:'Base',arc:'Arc',polygon:'Polygon',arbitrum:'Arbitrum',ethereum:'Ethereum',solana:'Solana',xlayer:'X Layer',bsc:'BNB Chain'}
const amount=(value:string,currency:string)=>currency+' '+(['NGN','UGX','KES'].includes(currency)?Number(value).toLocaleString('en-US',{maximumFractionDigits:2}):value)
const predictionUsd=(value:string|undefined)=>value&&value.length<=32&&/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)?Number(value).toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2}):''
/** Notification truth follows the original purchase, never its funding debit. */
export function pocketMoneyNotification(row:PocketActivityRow):PocketMoneyNotice|null {
 const source=(row.source||'').trim().toLowerCase().replace(/_/g,'-'),state=(row.bankSettlementStatus||row.paycrestStatus||'').trim().toLowerCase().replace(/_/g,' ')
 if(row.fundingOnly||row.fundingParent||source==='request'||source==='collection')return null
 if(source==='wallet-bridge'&&row.destination==='arc'&&row.activityLabel==='Cash top-up'&&state==='completed')return null
 if(source==='wallet-swap'||source==='wallet-bridge')return pocketExchangeNotification(row)
 const refunded=['refunded','reversed'].includes(state),refundAvailable=state==='refund available',failed=['failed','rejected','cancelled','canceled','expired','reverted'].includes(state)
 const bank=source==='bank-withdraw',bill=source==='bills',merchant=isIncomingPosPayment(row)||source==='bank-receive',purchase=source==='purchase'||source==='xpay'
 const success=(bank?['settled','completed']:bill?['delivered']:['confirmed','completed','successful','success','settled','paid']).includes(state)
 if(bank&&failed&&(row.txHash||row.handoffVerified))return null
 if(!success&&!refunded&&!refundAvailable&&!failed)return null
 if(!row.txHash)return null
 if(source==='wallet-withdrawal'&&/prediction/i.test((row.contextLabel||'')+' '+(row.activityLabel||''))){
  const cashAmount=Number(row.amount).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})
  const usdcAmount=row.receivedAmount&&Number.isFinite(Number(row.receivedAmount))?Number(row.receivedAmount).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:4}):''
  const eventId='pocket-payment:world-cash-withdrawal:'+row.eventId+':'+(failed?'failed':refunded?'refunded':'completed')
  const title=failed?'Cash withdrawal failed':refunded?'Cash withdrawal reversed':'Cash withdrawn'
  const body=failed?'Your World CASH withdrawal was not completed.':refunded?'Your World CASH withdrawal was reversed.':usdcAmount?`${cashAmount} CASH withdrawn; ${usdcAmount} USDC added to Pocket.`:`${cashAmount} CASH withdrawn to Pocket.`
  return {eventId,title,body,path:'/activity?receipt='+encodeURIComponent(row.eventId),tag:'pocket-payment:world-cash-withdrawal:'+row.eventId,occurredAt:row.statusUpdatedAt||row.ts}
 }
 if(source==='prediction-order'){
  const stake=predictionUsd(row.amount)
  const assetCode=/^WX(BTC|ETH|SOL|HYPE|XRP)/.exec(row.predictionTicker||'')?.[1]
  const assetName:Record<string,string>={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',HYPE:'Hyperliquid',XRP:'XRP'}
  const side=row.predictionSide==='up'?'Up':row.predictionSide==='down'?'Down':''
  if(!assetCode||!side)return null
  const eventId='pocket-payment:prediction-order:'+row.eventId+':'+(failed?'failed':refunded?'refunded':'completed')
  if(row.activityLabel==='Prediction sale'){
   const proceeds=predictionUsd(row.receivedAmount)
   return {eventId,title:failed?'Sale not completed':'Position sold',body:failed?`Your ${assetName[assetCode]} ${side} position could not be sold.`:proceeds?`Your ${assetName[assetCode]} ${side} position was sold. ${proceeds} returned to your cash balance.`:`Your ${assetName[assetCode]} ${side} position sale was confirmed.`,path:'/services/predictions/portfolio',tag:'pocket-payment:prediction-order:'+row.eventId,occurredAt:row.statusUpdatedAt||row.ts}
  }
  if(!stake)return null
  return {eventId,title:failed?'Prediction not placed':'Prediction placed',body:failed?`Your ${stake} ${assetName[assetCode]} ${side} prediction was not placed.`:`Your ${stake} ${assetName[assetCode]} ${side} position is open.`,path:'/services/predictions/portfolio',tag:'pocket-payment:prediction-order:'+row.eventId,occurredAt:row.statusUpdatedAt||row.ts}
 }
 const bankCurrency=row.fiatCurrency
 const symbol=bankCurrency?({NGN:'\u20a6',UGX:'USh',KES:'KSh',TZS:'TSh'} as const)[bankCurrency]:undefined
 if(bank&&(!symbol||!row.amountNgn||!/^\d+(?:\.\d+)?$/.test(row.amountNgn)||!Number.isFinite(Number(row.amountNgn))||Number(row.amountNgn)<=0))return null
 const local=bank&&symbol?symbol+(symbol==='\u20a6'?'':' ')+Number(row.amountNgn).toLocaleString('en-US',{maximumFractionDigits:2}):bill&&row.amountNgn&&['NGN','UGX','KES'].includes(row.fiatCurrency||'NGN')?amount(row.amountNgn,row.fiatCurrency||'NGN'):amount(row.assetSymbol?formatStockQuantity(row.amount):row.amount,row.assetSymbol||'USDC')
 const web=source==='hosted-checkout'||row.settlementType==='hosted_checkout'
 const gift=source==='gift'
 const kind=web?'Web payment '+(row.direction==='in'?'received':'sent'):gift?(row.direction==='in'?'Gift received':'Gift funded'):bank?'Bank transfer':bill?({airtime:'Airtime',data:'Data',electricity:'Electricity',tv:'TV'}[row.billCategory||'airtime']):merchant?'XPay payment':purchase?'Payment':source==='wallet-bridge'?'Bridge':source==='wallet-swap'?'Swap completed':row.direction==='in'?(row.assetSymbol||'USDC')+' received':(row.assetSymbol||'USDC')+' sent'
 const target=web?(row.merchantName||row.recipient||'merchant'):bank?(row.accountName||row.recipient||'your recipient'):bill?(row.billProvider||row.recipient||''):merchant?(row.activityLabel||row.contextLabel||'your terminal'):purchase?(row.recipient||row.memo||'merchant'):''
 let body=web?(row.direction==='in'?`${local} received for ${target}.`:`${local} paid to ${target}.`):gift?(row.direction==='in'?`${local} has been added to your Pocket.`:`Your ${local} gift is ready to share.`):bank?`Your ${local} transfer to ${target}${row.bankName?' at '+row.bankName:''} was successful.`:bill?`${local} ${kind.toLowerCase()} purchase completed${target?' with '+target:''}.`:merchant?`${local} received at ${target}.`:purchase?`${local} paid to ${target}.`:source==='wallet-bridge'?`${row.amount} ${row.assetSymbol||'USDC'} bridged from ${labels[row.chain]||row.chain} to ${labels[row.destination||'']||row.destination||'your wallet'}.`:source==='wallet-swap'?`Your swap on Arc completed. ${row.contextLabel||''}`:`${local} ${row.direction==='in'?'received':'sent'} on ${labels[row.chain]||row.chain}.`
 if(refunded&&source==='wallet-bridge'&&row.refundAmount&&row.refundAsset&&row.refundNetwork)body=`${row.refundAmount} ${row.refundAsset} was returned to your ${labels[row.refundNetwork]||row.refundNetwork} wallet from your ${row.assetSymbol||'USDC'} bridge.`
 else if(refunded)body=gift?`${local} from your unclaimed gift has been returned to your Pocket.`:`Your ${local} ${kind.toLowerCase()} was refunded.`
 else if(refundAvailable)body=`A refund is available for your ${local} ${kind.toLowerCase()}.`
 else if(failed)body=`Your ${local} ${kind.toLowerCase()} was not completed. Open for details.`
 const identity=bank?(row.bankOrderId||row.providerReference||row.eventId):row.eventId
 const tag='pocket-payment:'+source+':'+identity
 const status=refunded?'refunded':refundAvailable?'refund-available':failed?'failed':'completed'
 return {eventId:tag+':'+status,title:refundAvailable?'Refund available':refunded?(gift?'Gift refunded':'Refund completed'):failed?(source==='wallet-bridge'?'Bridge failed':kind+' failed'):bank?'Bank transfer successful':bill?kind+' purchase successful':source==='wallet-bridge'?'Bridge successful':kind,body,path:'/activity?receipt='+encodeURIComponent(bank?(row.bankOrderId||row.providerReference||row.eventId):row.eventId),tag,occurredAt:row.statusUpdatedAt||row.ts}
}

