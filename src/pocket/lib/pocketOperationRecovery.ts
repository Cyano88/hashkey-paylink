import {stockFundingStatus} from './pocketStockFunding'
import {parseUnits} from 'viem'
import {crossBridgeAsset} from './pocketCrossBridgeAssets'
import {pocketCashDelivery} from './pocketCashDelivery'
import {pocketBridgeResultPresentation} from './pocketBridgeResultPresentation'
import {pocketBridgeOperationAssets,pocketBridgeReceived,samePocketBridgeOperationRoute} from './pocketBridgeOperation'
import {cashDeliveredUnits} from './pocketCashFundingReference'
import type { PocketActivityRow as ApiActivityRow } from './pocketSchemas'
import type { PocketActivityRow as AppActivityRow } from '../models/pocketActivity'
type PocketActivityRow=ApiActivityRow & Pick<AppActivityRow,'cashFunding'|'cashNativeFee'|'cashNativeFeeAsset'|'cashInputUsdPrice'|'receiptInputUsdPrice'|'receiptOutputUsdPrice'>

export const POCKET_OPERATION_BALANCES_CHANGED = 'pocket:operation-balances-changed'
export const POCKET_OPERATIONS_UPDATED = 'pocket:operations-updated'
export type PocketOperation = {
  id: string; owner: string; kind: 'bridge' | 'swap'; createdAt: number;
  state: 'awaiting_approval' | 'processing' | 'completed' | 'failed' | 'refunded' | 'needs_review' | 'cancelled' | 'not_submitted';
  // Provider quote and identifiers are retained, never wallet authentication.
  pending: any;
}
const executing = new Set<string>()
export const beginPocketOperation=(owner:string,id:string)=>executing.add(owner.trim().toLowerCase()+':'+id)
export const endPocketOperation=(owner:string,id:string)=>{
 const removed=executing.delete(owner.trim().toLowerCase()+':'+id)
 if(removed&&typeof window!=='undefined')window.dispatchEvent(new Event(POCKET_OPERATIONS_UPDATED))
 return removed
}
export const pocketOperationExecuting=(owner:string,id:string)=>executing.has(owner.trim().toLowerCase()+':'+id)
const prefix = (owner: string) => 'pocket:operation:v1:' + encodeURIComponent(owner.trim().toLowerCase()) + ':'
/** Historical display evidence only. Never used to approve or settle a payment. */
export function receiptSourceUsdPrice(owner:string,row:PocketActivityRow,storage:Storage=localStorage){
 if(!owner||!row.providerReference||row.source!=='wallet-bridge'||!row.assetSymbol)return
 try{
  const id='bridge:'+row.providerReference
  const record=JSON.parse(storage.getItem(prefix(owner)+id)||'null')
  if(record?.owner!==owner.trim().toLowerCase()||record.id!==id)return
  const p=record.pending,q=p.quote
  if(q.purpose!=='cash'||q.source!==row.chain||q.asset!==row.assetSymbol||q.id!==row.providerReference||Number(q.amount)!==Number(row.amount))return
  return cashQuoteInputPrice(q,p.quoteToken)
 }catch{/* A receipt can predate the local operation journal. */}
}
export function cashQuoteInputPrice(q:{id:string;source:Parameters<typeof crossBridgeAsset>[0];asset:string;amount:string},quoteToken:string){
 try{
  const payload=JSON.parse(atob(quoteToken.split('.')[0].replace(/-/g,'+').replace(/_/g,'/')))
  const input=payload.input,swap=payload.providerQuote?.swap?.response
  if(payload.id!==q.id||input.source!==q.source||input.from!==q.asset||input.destination!=='base'||input.to!=='USDC')return
  if(payload.providerQuote?.kind==='xlayer-conversion'){
   const leg=payload.providerQuote.swap,token=crossBridgeAsset(q.source,q.asset)
   if(q.source!=='xlayer'||leg.chainId!==196||leg.tokenIn.symbol!==token.symbol||leg.tokenIn.address.toLowerCase()!==token.address.toLowerCase()||leg.tokenIn.decimals!==token.decimals||leg.amountUnits!==input.amountUnits||parseUnits(q.amount,token.decimals).toString()!==input.amountUnits)return
   const price=Number(leg.inputUsdPrice)
   return Number.isFinite(price)&&price>0?price:undefined
  }
  if(!swap)return
  const token=crossBridgeAsset(q.source,q.asset),from=swap.action.fromToken
  if(from.symbol!==token.symbol||from.address.toLowerCase()!==token.address.toLowerCase()||from.decimals!==token.decimals||swap.action.fromAmount!==input.amountUnits||parseUnits(q.amount,token.decimals).toString()!==input.amountUnits)return
  const price=Number(swap.estimate.fromAmountUSD)/Number(q.amount)
  if(Number.isFinite(price)&&price>0)return price
 }catch{/* Older operations may have no source valuation. */}
}
/** Unit prices from the saved review, used only for receipt estimates. */
export function receiptQuotePrices(owner:string,row:PocketActivityRow,storage:Storage=localStorage):Record<string,number>{
 if(!owner||!row.providerReference)return {}
 const kind=row.source==='wallet-bridge'?'bridge':row.source==='wallet-swap'?'swap':undefined
 if(!kind)return {}
 try{
  const id=kind+':'+row.providerReference
  const record=JSON.parse(storage.getItem(prefix(owner)+id)||'null'),q=record?.pending?.quote
  if(record?.owner!==owner.trim().toLowerCase()||record.id!==id||q.id!==row.providerReference||(q.source??q.network)!==row.chain)return {}
  const input=q.asset??q.tokenIn?.symbol,output=q.destinationAsset??q.tokenOut?.symbol
  if(input!==row.assetSymbol||row.destinationAsset&&output!==row.destinationAsset)return {}
  const prices:Record<string,number>={}
  const add=(symbol:string,price:unknown)=>{if(symbol&&typeof price==='number'&&Number.isFinite(price)&&price>0)prices[symbol]=price}
  add(input,q.inputUsdPrice)
  add(output,q.outputUsdPrice??(Number(q.receive)>0?Number(q.receiveUsdValue)/Number(q.receive):undefined))
  return prices
 }catch{return {}}
}
export function readPocketOperations(owner: string, storage: Storage = localStorage): PocketOperation[] {
  return Object.keys(storage).filter(key => key.startsWith(prefix(owner))).flatMap(key => {
    try { const record = JSON.parse(storage.getItem(key) || 'null'); return record?.id && record.pending?.quote?.id && record.pending?.quoteToken && ['bridge','swap'].includes(record.kind) && record.owner === owner.trim().toLowerCase() ? [record] : [] } catch { return [] }
  })
}
export function trackPocketOperation(owner: string, kind: PocketOperation['kind'], pending: any, state?: PocketOperation['state'], storage: Storage = localStorage) {
  if (!owner || !pending?.quote?.id || !pending.quoteToken) return
  if(pending.approvalCompleted&&state==='awaiting_approval')state='processing'
  const id = kind + ':' + pending.quote.id, key = prefix(owner) + id
  let old: PocketOperation | null = null
  try {old=JSON.parse(storage.getItem(key)||'null')}catch{/* Replace a damaged entry only with a valid operation. */}
  if(kind==='bridge'&&old&&!samePocketBridgeOperationRoute(old.pending?.quote,pending.quote))return
  // Enrich older settled top-ups without reopening or replacing their terminal proof.
  if(old?.state==='completed'&&state==='completed'&&kind==='bridge'&&old.pending.quote.purpose==='cash'&&old.pending.quote.asset==='USDT'&&old.pending.quote.destination==='base'&&['bsc','xlayer'].includes(old.pending.quote.source)&&!old.pending.cashReceivedAmount&&pending.quoteToken===old.pending.quoteToken&&/^0x[0-9a-f]{64}$/i.test(old.pending.destinationTxHash||'')&&pending.destinationTxHash===old.pending.destinationTxHash&&cashDeliveredUnits(pending.cashReceivedAmount)!==null){
    const enriched={...old,pending:{...old.pending,cashReceivedAmount:pending.cashReceivedAmount}}
    storage.setItem(key,JSON.stringify(enriched))
    if(typeof window!=='undefined')window.dispatchEvent(new Event(POCKET_OPERATIONS_UPDATED))
    return enriched
  }
  if (old && (['completed','refunded'].includes(old.state) || (old.state==='failed' && !(!old.pending.txHash&&['cancelled','not_submitted'].includes(state||''))))) return
  if(old&&['cancelled','not_submitted'].includes(old.state)&&(!state||['awaiting_approval','processing','needs_review'].includes(state))&&!pending.txHash)return
  // Restoring a saved request is not evidence that approval or submission advanced.
  const record: PocketOperation = {id, owner: owner.trim().toLowerCase(), kind, state: state ?? old?.state ?? 'processing', createdAt: old?.createdAt || Date.now(), pending: {...old?.pending, ...pending}}
  if(old&&JSON.stringify(old)===JSON.stringify(record))return
  storage.setItem(key, JSON.stringify(record))
  if (typeof window !== 'undefined') {
    const delivered = (p:typeof pending) => Boolean(p?.destinationTxHash && (p.deliveryObserved || p.deliveryConfirmed))
    const changed = (!!record.pending.stockDeliveryProof&&!old?.pending.stockDeliveryProof) || (record.state !== old?.state && ['completed','refunded','failed'].includes(record.state)) ||
      (record.pending.sourceConfirmed && !old?.pending.sourceConfirmed) ||
      (delivered(record.pending) && !delivered(old?.pending))
    if (changed) window.dispatchEvent(new CustomEvent(POCKET_OPERATION_BALANCES_CHANGED,{detail:record.owner}))
    window.dispatchEvent(new Event(POCKET_OPERATIONS_UPDATED))
  }
  return record
}
export function migratePocketOperations(owner: string) {
  for (const network of ['base','ethereum','polygon','arbitrum','solana']) {
    try {
      const saved = JSON.parse(localStorage.getItem('pocket:native-swap:'+owner+':'+network) || 'null')
      if (saved?.approvalFinished && saved.quote?.network === network && saved.quote.id && saved.quoteToken && !localStorage.getItem(prefix(owner)+'swap:'+saved.quote.id)) {
        trackPocketOperation(owner,'swap',{...saved,approvalCompleted:true},'processing')
      }
    } catch { /* Leave unreadable drafts alone. */ }
  }
  const bridge = 'pocket:usdt-bridge:v1:' + encodeURIComponent(owner)
  const swap = 'pocket:arc-mainnet:swap:' + owner
  for (const [key, storage, kind] of [[bridge, localStorage, 'bridge'], [swap, sessionStorage, 'swap']] as const) {
    let saved: any
    try {saved=JSON.parse(storage.getItem(key)||'null')}catch{continue}
    if (saved?.quote?.id && saved.quoteToken) { trackPocketOperation(owner, kind, saved); storage.removeItem(key) }
  }
}
export function mergePocketOperations(rows: PocketActivityRow[], records: PocketOperation[]): PocketActivityRow[] {
  const result = [...rows]
  for (const record of records) {
    const p = record.pending, q = p.quote, source = record.kind === 'bridge' ? 'wallet-bridge' : 'wallet-swap'
    const network = record.kind === 'bridge' ? q.source : q.network || 'arc'
    let bridgeAssets:ReturnType<typeof pocketBridgeOperationAssets>|undefined
    try{if(record.kind==='bridge')bridgeAssets=pocketBridgeOperationAssets(q)}catch{continue}
    const cashDelivery=pocketCashDelivery(q,p,record.state)
    const approvalPriceExpired=q.purpose==='cash'&&p.circleApprovalPending===true&&record.state==='awaiting_approval'&&!p.txHash&&q.expiresAt<=Date.now()
    const stock=record.kind==='bridge'&&p.stockFunding===true
    const displayState=stock?stockFundingStatus(p,record.state):cashDelivery?'completed':approvalPriceExpired?'quote_expired':record.kind==='bridge'&&q.purpose!=='cash'?pocketBridgeResultPresentation({state:record.state,txHash:p.txHash,sourceConfirmed:p.sourceConfirmed,deliveryObserved:!!p.destinationTxHash&&p.deliveryObserved,deliveryConfirmed:!!p.destinationTxHash&&p.deliveryConfirmed}).activityState:record.state
    const received=pocketBridgeReceived(p,displayState)
    const outputAsset=bridgeAssets?.destination||(record.kind==='swap'?q.tokenOut?.symbol:undefined)
    const receivedFields=received&&outputAsset?{receivedAmount:received,destinationAsset:outputAsset,...(p.destinationTxHash?{destinationTxHash:p.destinationTxHash}:{})}:{}
    const index = result.findIndex(row => row.source === source && row.chain === network && (row.providerReference === q.id || (p.txHash && (network==='solana'?row.txHash===p.txHash:row.txHash?.toLowerCase()===p.txHash.toLowerCase()))))
    if ((['cancelled','not_submitted'].includes(record.state)||record.kind==='bridge'&&q.rail==='cross'&&record.state==='needs_review'&&p.preparationOnly===true&&!p.approvalCompleted) && !p.txHash) {
      if (index >= 0 && !result[index].txHash && !['completed','confirmed','paid','success','successful','refunded'].includes(result[index].paycrestStatus || '')) result.splice(index,1)
      continue
    }
    // A provider-confirmed unsigned swap request is not transaction history.
    // Keep the durable operation for reconciliation; a hash or later settlement
    // always restores visibility, including when it arrives from the server first.
    if (record.state === 'awaiting_approval' && !p.txHash) {
      if (index < 0) continue
      const server = result[index]
      if (!server.txHash && !['completed','confirmed','paid','success','successful','failed','refunded'].includes(server.paycrestStatus || '')) result.splice(index, 1)
      continue
    }
    const local: PocketActivityRow = {...(stock?{activityLabel:'Stock Cash funding'}:{}),...(q.purpose==='cash'&&(q.destination==='base'||record.kind==='swap'&&q.network==='base'&&q.tokenOut?.symbol==='USDC')?{cashFunding:true,activityLabel:'Cash funding'}:{}),eventId: 'operation:' + record.id, providerReference: q.id, txHash: p.txHash || '', destinationTxHash:p.destinationTxHash, chain: network, payer: p.walletAddress || q.walletAddress || 'Pocket wallet', amount: q.amount, ...(record.kind==='bridge'&&q.fee?{feeAmount:q.fee,feeAsset:bridgeAssets?.source}:{}), ...(bridgeAssets?{destinationAsset:bridgeAssets.destination}:{}),...receivedFields, ...(record.state==='refunded'?{refundAsset:p.refundAsset,refundAmount:p.refundAmount,refundNetwork:p.refundNetwork,refundTxHash:p.refundTxHash}:{}), assetSymbol: record.kind === 'bridge' ? pocketBridgeOperationAssets(q).source : q.tokenIn.symbol, ts: record.createdAt, source, direction: 'out', paycrestStatus: displayState,...(record.kind==='bridge'?{bridgeSettlementPending:!cashDelivery&&displayState==='completed'&&record.state!=='completed'}:{}), destination: q.destination || q.tokenOut?.symbol, memo: record.kind === 'bridge' ? 'Bridge' : 'Swap'}
    if(local.cashFunding&&displayState==='completed'){
      const feeAmount=record.kind==='bridge'?(q.combinedFee??q.fee):(p.fee??q.fee)
      const feeAsset=record.kind==='bridge'?bridgeAssets?.source:(p.feeAsset??q.feeAsset)
      if(feeAsset&&feeAmount!=null&&Number.isFinite(Number(feeAmount))&&Number(feeAmount)>=0){
        local.feeAmount=String(feeAmount);local.feeAsset=feeAsset
        if(index>=0&&(!result[index].feeAmount||q.combinedFee!=null))result[index]={...result[index],feeAmount:local.feeAmount,feeAsset}
      }
      const nativeFee=q.walletGas?p.paidNativeFee:q.nativeFee
      if(q.nativeFeeAsset&&Number(nativeFee)>0){
        local.cashNativeFee=nativeFee;local.cashNativeFeeAsset=q.nativeFeeAsset
        if(index>=0)result[index]={...result[index],cashNativeFee:nativeFee,cashNativeFeeAsset:q.nativeFeeAsset}
      }
    }
    const inputUsdPrice=q.inputUsdPrice??p.cashInputUsdPrice??(local.cashFunding&&record.kind==='bridge'?cashQuoteInputPrice(q,p.quoteToken):undefined)
    if(local.cashFunding&&typeof inputUsdPrice==='number'&&Number.isFinite(inputUsdPrice)&&inputUsdPrice>0){
      local.cashInputUsdPrice=inputUsdPrice
      if(index>=0&&result[index].assetSymbol===local.assetSymbol)result[index]={...result[index],cashInputUsdPrice:inputUsdPrice}
    }
    if(record.kind==='swap'&&record.state==='completed'){
      const fee=p.fee??q.fee,feeAsset=p.feeAsset??q.feeAsset
      if(fee!=null&&feeAsset){local.feeAmount=String(fee);local.feeAsset=feeAsset}
      if(q.inputUsdPrice>0)local.receiptInputUsdPrice=q.inputUsdPrice
      if(q.outputUsdPrice>0)local.receiptOutputUsdPrice=q.outputUsdPrice
      if(index>=0){
        const server=result[index]
        if(server.assetSymbol===local.assetSymbol&&(!server.destinationAsset||server.destinationAsset===outputAsset)){
          result[index]={...local,...server,receivedAmount:server.receivedAmount??local.receivedAmount,destinationAsset:server.destinationAsset??local.destinationAsset,feeAmount:server.feeAmount??local.feeAmount,feeAsset:server.feeAsset??local.feeAsset}
        }
      }
    }
    if (index < 0) result.push(local)
    else if (result[index].bridgeSettlementPending&&['completed','failed','refunded'].includes(record.state)||!['completed','confirmed','success','successful','paid','failed','refunded','reversed'].includes(result[index].paycrestStatus || '')) result[index] = {...result[index],...local,eventId:result[index].eventId,destinationTxHash:p.destinationTxHash||result[index].destinationTxHash}
    else if(result[index].paycrestStatus==='completed'&&displayState==='completed'&&received&&bridgeAssets&&(!result[index].destinationAsset||result[index].destinationAsset===bridgeAssets.destination)&&(!result[index].receivedAmount||result[index].receivedAmount===received))result[index]={...result[index],receivedAmount:result[index].receivedAmount||received,destinationAsset:result[index].destinationAsset||bridgeAssets.destination,destinationTxHash:result[index].destinationTxHash||p.destinationTxHash}
  }
  return result.sort((a, b) => b.ts - a.ts)
}
