import type { PaycrestOrderRecord } from './paycrest-pos.js'
const progress: Record<string,number> = {initiated:0,created:0,pending:0,processing:0,deposited:1,fulfilling:2,fulfilled:3,settling:4,settled:5,refunding:6,refunded:7}
export function mergePaycrestOrder(current: PaycrestOrderRecord | undefined, incoming: PaycrestOrderRecord): PaycrestOrderRecord {
 if(!current)return incoming
 if(current.intent_id!==incoming.intent_id || current.paycrest_order_id!==incoming.paycrest_order_id)throw new Error('Payout identity mismatch.')
 const old=current.status.toLowerCase(),next=incoming.status.toLowerCase()
 const stale=Date.parse(incoming.updated_at)<Date.parse(current.updated_at)
 const regresses=(progress[old]!==undefined && progress[next]!==undefined && progress[next]<progress[old]) || (['failed','expired','cancelled','canceled'].includes(old) && (progress[next]??99)<1)
 const terminalRegression=(old==='settled' && !['settled','refunding','refunded'].includes(next)) || (old==='refunded' && next!=='refunded')
 const held=current.source==='bank-send'&&current.status_detail==='under_review'&&!['settled','refunded'].includes(old)
 const holdRegression=held&&['expired','cancelled','canceled','failed','initiated','created'].includes(next)
 const lateHold=current.source==='bank-send'&&incoming.status_detail==='under_review'&&next==='pending'&&['expired','cancelled','canceled','failed'].includes(old)
 // A delayed deposit write must not roll back a newer provider decision.
 const lateDeposit=incoming.gateway_handoff_tx&&['expired','failed','cancelled','canceled','rejected','reverted','refunding'].includes(old)&&
  ['deposited','fulfilling','fulfilled','validated','settling'].includes(next)
 const preserve=lateDeposit||stale||(regresses&&!lateHold)||terminalRegression||holdRegression
 const merged=preserve?{...incoming,...current}:{...current,...incoming}
 for(const key of ['tx_hash','payer_email','payer_wallet','provider_amount_paid','provider_amount_returned','provider_percent_settled'] as const){
  if(!merged[key])merged[key]=current[key]||incoming[key]
 }
 if(current.funding_tx_hash && incoming.funding_tx_hash && current.funding_tx_hash.toLowerCase()!==incoming.funding_tx_hash.toLowerCase())throw new Error('Verified funding transaction cannot be replaced.')
 if(current.gateway_handoff_tx&&incoming.gateway_handoff_tx&&current.gateway_handoff_tx!==incoming.gateway_handoff_tx)throw Error('Bank deposit changed.')
 const handoff=current.gateway_handoff_tx||incoming.gateway_handoff_tx
 const funding=current.funding_tx_hash||incoming.funding_tx_hash
 if(handoff&&funding&&handoff!==funding)throw Error('Bank deposit and funding disagree.')
 if(handoff)merged.gateway_handoff_tx=handoff
 if(funding){merged.funding_tx_hash=funding;merged.tx_hash=funding}
 if(merged.source==='bank-send'){
  if(['settled','refunded'].includes(merged.status.toLowerCase()))merged.status_detail=undefined
  else if(held)merged.status_detail='under_review'
 }
 if(!merged.refund_reason)merged.refund_reason=current.refund_reason||incoming.refund_reason
 return merged
}
export function updatePaycrestOrderStore(current: {orders: Record<string,PaycrestOrderRecord>} | undefined, incoming: PaycrestOrderRecord, allowReplacement = false){
 const orders={...(current?.orders||{})}
 const active=orders[incoming.intent_id]
 const existing=orders[incoming.paycrest_order_id] || (active?.paycrest_order_id===incoming.paycrest_order_id ? active : undefined)
 if(active && active.paycrest_order_id!==incoming.paycrest_order_id && !existing && !allowReplacement)throw new Error('Unknown payout replacement.')
 if(allowReplacement && active && active.paycrest_order_id!==incoming.paycrest_order_id && (active.tx_hash || ['deposited','pending','fulfilling','fulfilled','validated','settling','settled','refunding','refunded'].includes(active.status.toLowerCase())))throw new Error('Funded payout cannot be replaced.')
 const saved=mergePaycrestOrder(existing,incoming)
 if(!active || active.paycrest_order_id===saved.paycrest_order_id || allowReplacement)orders[saved.intent_id]=saved
 orders[saved.paycrest_order_id]=saved
 return {orders}
}

/** Provider lifecycle references are hints, never replacements for verified funding. */
export function paycrestTransactionReferences(record: PaycrestOrderRecord, data: any) {
 const provider = [data?.txHash,data?.tx_hash,data?.transactionHash,data?.transaction_hash,data?.depositTxHash,data?.deposit_tx_hash,data?.source?.txHash,data?.source?.tx_hash,data?.payment?.txHash,data?.payment?.tx_hash,record.provider_tx_hash].find(value=>typeof value==='string'&&/^0x[a-fA-F0-9]{64}$/.test(value))
 return {tx_hash:record.funding_tx_hash||record.tx_hash||provider,provider_tx_hash:provider}
}
