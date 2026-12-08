import type {PocketActivityRow} from '../models/pocketActivity'
export const activityEstimates=new Map<string,string>()
const storageKey='pocket.activity.fiat-estimates.v1'
try {
  const entries:unknown=JSON.parse(localStorage.getItem(storageKey) || '[]')
  if(Array.isArray(entries)) for(const pair of entries.slice(-512)){
    if(Array.isArray(pair) && typeof pair[0]==='string' && typeof pair[1]==='string' && pair[1].length<=80) activityEstimates.set(pair[0],pair[1])
  }
} catch { /* Storage is optional. */ }

export function rememberActivityEstimate(key:string,amount:string){
 if(activityEstimates.has(key))return
 if(activityEstimates.size>=512)activityEstimates.delete(activityEstimates.keys().next().value!)
 activityEstimates.set(key,amount)
 try{localStorage.setItem(storageKey,JSON.stringify([...activityEstimates]))}catch{/* Storage is optional. */}
}
export function activityEstimateKey(email:string,row:PocketActivityRow,asset:string,localAmount:number|null,sourceCurrency:string,raw:string,displayCurrency:string){
 return JSON.stringify([email,row.chain,row.eventId,row.txHash,row.source,row.direction,row.amount,asset,localAmount,sourceCurrency,raw,displayCurrency])
}
