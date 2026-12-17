import type {PaymentExecutionIntent} from './payment-execution-intents.js'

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
