import {createHash} from 'node:crypto'
import type {PaymentExecutionIntent} from './payment-execution-intents.js'

// Historical receipts remain readable after the pilot closes. This checks identity
// only. Dispatch still requires the time window, enabled flag and unused journal.
export function bankPilotAccount(owner:string){
 return createHash('sha256').update('pocket-bank-20261217-v1:'+owner).digest('hex')==='52c21a461f9f042fc98981cadb586dc3c2f4d63705709293b63d64637a0fb0a0'
}

export function withBankFundingSource<T extends object>(owner:string, rows:T[], intents:PaymentExecutionIntent[]):T[]{
  const direct=new Map<string,string>()
  for(const intent of intents){
    if(intent.ownerId===owner && intent.kind==='bank_payout' && intent.metadata?.funding==='gateway-direct' &&
       intent.resourceId && intent.providerReference)direct.set(intent.resourceId,intent.providerReference)
  }
  if(!direct.size)return rows
  return rows.map(row=>{
    if(!('source' in row) || row.source!=='bank-withdraw' ||
       !('providerReference' in row) || typeof row.providerReference!=='string' ||
       !('bankOrderId' in row) || typeof row.bankOrderId!=='string' ||
       direct.get(row.providerReference)!==row.bankOrderId)return row
    return {...row,payer:'Pocket Cash'}
  })
}
