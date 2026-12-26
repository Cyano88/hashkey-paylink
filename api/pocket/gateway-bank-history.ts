import type {PaymentExecutionIntent} from './payment-execution-intents.js'

import {formatUnits,parseUnits} from 'viem'

// Paycrest's deposit includes provider fees. Gateway charges its own fee on top.
export function bankCashAmounts(intent:PaymentExecutionIntent,amount:unknown){
  const {bankPrincipal,bankGatewayFee}=intent.metadata??{}
  if(typeof amount!=='string'||!/^\d{1,15}(?:\.\d{1,6})?$/.test(amount)||
     ![bankPrincipal,bankGatewayFee].every(x=>typeof x==='string'&&/^\d{1,18}$/.test(x)))return {}
  const deposit=parseUnits(amount,6),principal=BigInt(bankPrincipal)
  if(principal<=0n||principal>deposit)return {}
  const debit=deposit+BigInt(bankGatewayFee)
  return {bankCashDebit:formatUnits(debit,6),bankCashFee:formatUnits(debit-principal,6)}
}

export function withBankFundingSource<T extends object>(owner:string, rows:T[], intents:PaymentExecutionIntent[]):T[]{
  const direct=new Map<string,PaymentExecutionIntent>()
  for(const intent of intents){
    if(intent.ownerId===owner && intent.kind==='bank_payout' && intent.metadata?.funding==='gateway-direct' &&
       intent.resourceId && intent.providerReference)direct.set(intent.resourceId,intent)
  }
  if(!direct.size)return rows
  return rows.map(row=>{
    if(!('source' in row) || row.source!=='bank-withdraw' ||
       !('providerReference' in row) || typeof row.providerReference!=='string' ||
       !('bankOrderId' in row) || typeof row.bankOrderId!=='string' ||
       direct.get(row.providerReference)?.providerReference!==row.bankOrderId)return row
    const paid='bankSettlementStatus' in row&&row.bankSettlementStatus==='settled'
    const deposited='bankSettlementStatus' in row&&['deposited','fulfilling','fulfilled','validated','settling'].includes(String(row.bankSettlementStatus))&&
      'handoffVerified' in row&&row.handoffVerified===true
    const amounts=(paid||deposited)&&'amount' in row?bankCashAmounts(direct.get(row.providerReference)!,row.amount):{}
    const intent=direct.get(row.providerReference)!
    // Refreshing a provider snapshot must not make an old payment a new alert.
    const returned='bankSettlementStatus' in row&&['refunded','reversed'].includes(String(row.bankSettlementStatus))&&
      intent.state==='failed'&&intent.failureCode==='PROVIDER_REFUNDED'
    const timestamp=((paid&&intent.state==='completed')||returned)&&Number.isFinite(intent.updatedAt)?{statusUpdatedAt:intent.updatedAt}:{}
    return {...row,payer:'Pocket Cash',...amounts,...timestamp}
  })
}
