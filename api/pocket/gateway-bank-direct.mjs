import {createHash} from 'node:crypto'
import {isAddress,parseUnits,zeroAddress} from 'viem'
import {verifyBankReturn} from './gateway-bank-refund.mjs'
import {observedBankMint,recentBankMint} from './gateway-delivery.mjs'
import {multiAuthorization} from './gateway-multi.mjs'

function check(value){if(!value)throw Error('Bank transfer needs a new review')}
const hash=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex')
function fiatUnits(value,currency){
 check(typeof value==='string'&&/^\d{1,28}(?:\.\d{1,2})?$/.test(value))
 const n=parseUnits(value,2)
 check(n>0n&&(currency!=='UGX'||n%100n===0n))
 return n
}
function units(value){
 const s=String(value)
 check(/^(0|[1-9]\d{0,9})(\.\d{1,6})?$/.test(s))
 const n=parseUnits(s,6)
 check(n>0n&&n<=BigInt(Number.MAX_SAFE_INTEGER))
 return String(n)
}
function wallet(value){
 check(typeof value==='string'&&isAddress(value)&&value!==zeroAddress)
 return value.toLowerCase()
}

// The caller must load a dedicated, authenticated bank execution from the server.
// Never use an ordinary Base payout intent or client-supplied order details.
function orderRevision(owner,id,execution,order,recipient,payer,total,expiresAt){
 const m=execution.metadata
 return hash([owner,id,execution.id,order.paycrest_order_id,m.bankCode,order.bank_last4,order.bank_account_name,
  m.beneficiaryFingerprint,order.amount_ngn,order.fiat_currency,recipient,payer,total,expiresAt])
}
export function bankTerms(owner,id,execution,order,now){
 const m=execution.metadata
 check(owner&&id&&execution.ownerId===owner&&execution.kind==='bank_payout'&&m?.funding==='gateway-direct'&&
  execution.resourceId===id&&order.intent_id===id&&order.paycrest_order_id&&execution.providerReference===order.paycrest_order_id&&
  execution.state==='authorized'&&!execution.transactionHash&&!order.tx_hash&&!order.funding_tx_hash&&
  ['initiated','pending'].includes(order.status)&&order.source_token==='USDC'&&order.source_network==='base'&&
  m.asset==='USDC'&&m.fiatCurrency===order.fiat_currency&&['NGN','UGX','KES','TZS'].includes(m.fiatCurrency)&&
  fiatUnits(m.amountNgn,m.fiatCurrency)===fiatUnits(order.amount_ngn,order.fiat_currency)&&
  m.bankLast4===order.bank_last4&&m.accountName===order.bank_account_name&&m.beneficiaryFingerprint&&m.bankCode)
 const a=order.raw?.providerAccount??order.raw?.provider_account
 check(a&&a.network==='base'&&a.currency==='USDC'&&!a.memo)
 const recipient=wallet(order.receive_address),payer=wallet(order.refund_address)
 check(recipient===wallet(a.receiveAddress??a.receive_address)&&wallet(order.payer_wallet)===payer&&recipient!==payer&&
  !['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913','0x77777777dcc4d5a8b6e418fd04d8997ef11000ee','0x2222222d7164433c4c09b0b0d809a9b52c04c205'].includes(recipient))
 const total=units(order.amount_usdc)
 check(total===units(execution.amount)&&total===units(a.amountToTransfer??a.amount_to_transfer))
 // Buffer is a local cutoff, never a guarantee of delivery before provider expiry.
 const expiresAt=Math.min(Date.parse(order.valid_until),Date.parse(a.validUntil??a.valid_until))-120000
 check(Number.isSafeInteger(expiresAt)&&expiresAt>now)
 const revision=orderRevision(owner,id,execution,order,recipient,payer,total,expiresAt)
 return {owner,kind:'bank',state:'review',payment:'bank-direct:'+hash([id]),recipient,payer,total,revision,expiresAt}
}

// Only a dedicated pilot execution may reach this adapter.
export function directBankGateway(owner,id,domain,deps){
 const {readOwned,canAcceptMint,readProviderDetail,now=Date.now,...gateway}=deps
 check([6,26].includes(domain)&&typeof owner==='string'&&owner&&typeof id==='string'&&id)
 const payment='bank-direct:'+hash([id])
 async function readPayment(){
  const {execution,order}=await readOwned(owner,id)
  check(await canAcceptMint(owner,order)===true)
  return bankTerms(owner,id,execution,order,now())
 }
 const service=multiAuthorization({...gateway,now,pilotOwner:owner,readPayment,bankPayment:true,sourceDomain:domain,sendOnly:true})
 return {
  async review(){
   check(!await gateway.journal.lookup(owner,payment))
   const q=await service.prepare(owner,payment)
   check(q.legs.length===1&&q.legs[0].domain===domain)
   return q
  },
  async confirm(token,signature){
   const result=await service.confirm(owner,payment,token,[{domain,signature}])
   check(result.state==='checking'||result.state==='funded')
   return {state:'checking'}
  },
  async paidBeforeFinality(onDeposit){
   const proof=await gateway.journal.bankProof(owner,payment)
   if(!proof)return null
   const {execution,order}=await readOwned(owner,id)
   const a=order.raw?.providerAccount
   const deadline=Math.min(Date.parse(order.valid_until),Date.parse(a?.validUntil))-120000
   const recipient=wallet(order.receive_address)
   check(execution.ownerId===owner&&execution.resourceId===id&&execution.metadata.funding==='gateway-direct'&&
    execution.providerReference===order.paycrest_order_id&&order.intent_id===id&&order.source_network==='base'&&
    order.source_token==='USDC'&&proof.recipient===recipient&&proof.units===units(order.amount_usdc)&&
    proof.bankRevision===orderRevision(owner,id,execution,order,recipient,wallet(order.refund_address),proof.units,deadline))
   const detail=await readProviderDetail(order.paycrest_order_id)
   if(detail?.id!==order.paycrest_order_id)return null
   // A deposit event selects the receipt to verify. It is never proof of delivery.

   const deposits=Array.isArray(detail.transactionLogs)
    ?detail.transactionLogs.filter(event=>event?.status==='crypto_deposited'):[]
   const hint=deposits.length===1?deposits[0].tx_hash:undefined
   if(order.gateway_handoff_tx){
    if(['refunded','refunding'].includes(detail.status))return {state:'verify-refund'}
    if(['expired','failed','cancelled','canceled','rejected','reverted'].includes(detail.status))return {state:'needs-review'}
   }
   if(detail.status!=='settled'){
    if(!['initiated','created','pending','processing','deposited','fulfilling','fulfilled','validated','settling'].includes(detail.status))return null
    if(!deposits.length&&order.gateway_handoff_tx){
     check(!order.funding_tx_hash||order.funding_tx_hash===order.gateway_handoff_tx)
     return {state:'handed-off',tx:order.gateway_handoff_tx}
    }
    if(!deposits.length&&!order.funding_tx_hash&&proof.recent&&now()<deadline+120000){
     const tx=await recentBankMint(proof,gateway.clients.base)
     if(!tx)return null
     onDeposit?.()
     return {state:'handed-off',tx}
    }
    if(typeof hint!=='string'||!/^0x[0-9a-f]{64}$/i.test(hint))return null
    onDeposit?.()
    const hash=hint.toLowerCase()
    check(!order.funding_tx_hash||order.funding_tx_hash===hash)
    check(!order.gateway_handoff_tx||order.gateway_handoff_tx===hash)
    if(!order.gateway_handoff_tx){
     const observed=await observedBankMint(proof,gateway.clients.base,hash)
     if(observed.tx!==hash)return null
    }
    return {state:'handed-off',tx:hash}
   }
   const {tx}=await observedBankMint(proof,gateway.clients.base,hint)
   if(!tx)return null
   check(!order.gateway_handoff_tx||order.gateway_handoff_tx===tx)
   check(!order.funding_tx_hash||order.funding_tx_hash===tx)
   return {state:'settled',tx,detail,afterSettlement:()=>gateway.journal.bankDelivered(owner,payment,proof.hash,proof.bankRevision,tx)}
  },
  async status(){
   const row=await gateway.journal.lookup(owner,payment)
   if(!row)return {state:'unsubmitted'}
   if(row.state!=='funded'&&!row.delivered)return {state:'checking'}
   const {execution,order}=await readOwned(owner,id)
   check(execution.ownerId===owner&&execution.resourceId===id&&execution.metadata.funding==='gateway-direct'&&
    execution.providerReference===order.paycrest_order_id&&order.intent_id===id)
   const a=order.raw?.providerAccount??order.raw?.provider_account
   const deadline=Math.min(Date.parse(order.valid_until),Date.parse(a?.validUntil??a?.valid_until))-120000
   check(row.revision===orderRevision(owner,id,execution,order,wallet(order.receive_address),wallet(order.refund_address),units(order.amount_usdc),deadline))
   check(row.transactions.length===1&&/^0x[0-9a-f]{64}$/.test(row.transactions[0]))
   if(order.funding_tx_hash)check(order.funding_tx_hash===row.transactions[0])
   // A restart may leave the ledger unfinished after the journal clears its finality timer.
   // Only reuse the stored settlement when the independently verified mint matches.
   if(row.delivered||(row.state==='funded'&&order.status==='settled'&&order.tx_hash===row.transactions[0])){
    check(order.status==='settled'&&order.tx_hash===row.transactions[0])
    return {state:'delivered',tx:row.transactions[0]}
   }
   if(order.status==='refunded'||order.status==='expired'){
    if(readProviderDetail){
     try{
      const detail=await readProviderDetail(order.paycrest_order_id)
      return await verifyBankReturn(order,detail,gateway.clients.base)
     }catch{return {state:'verify-refund'}}
    }
    if(order.status==='refunded')return {state:'verify-refund'}
   }
   if(['expired','failed','cancelled','canceled','refunding'].includes(order.status))return {state:'needs-review'}
   // A confirmed mint alone cannot prove fiat settlement.
   if(order.status!=='settled')return {state:'awaiting-provider',mintHash:row.transactions[0]}
   if(!order.funding_tx_hash)return {state:'verify-funding',mintHash:row.transactions[0]}
   check(order.funding_tx_hash===row.transactions[0])
   return {state:'settled'}
  }
 }
}
