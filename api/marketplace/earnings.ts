import type {MarketplaceBook} from './accounting.js'
import type {SellerIdentityStore} from './seller-identity.js'

const fields=['available','pending','reserved','paid','refunded'] as const
type Scope={role:'platform'}|{role:'seller';sellerId:string}
export function earningsByAsset(books:MarketplaceBook[],projectId:string,scope:Scope){
 const totals=new Map<string,Record<typeof fields[number],bigint>>()
 const seen=new Set<string>()
 for(const book of books){
  const {plan,balances}=book
  if(plan.projectId!==projectId)continue
  if(seen.has(plan.paymentId))throw Error('Duplicate marketplace payment.')
  seen.add(plan.paymentId)
  const observed=book.collectionStatus==='pending_finality' && !!book.collectionObservation
  const funded=!!book.fundingEvidence && (!book.collectionStatus||book.collectionStatus==='finalized')
  if(!funded&&!observed)continue
  if(plan.network!=='base'||!['USDC','USDT'].includes(plan.asset))throw Error('Unknown settlement asset.')
  const rows=new Map(balances.map(b=>[b.allocationId,b]))
  if(rows.size!==balances.length||rows.size!==plan.allocations.length)throw Error('Inconsistent balances.')
  for(const a of plan.allocations){
   const row=rows.get(a.id)
   if(!row)throw Error('Missing settlement balance.')
   rows.delete(a.id)
   if(a.role!==scope.role||scope.role==='seller'&&a.sellerId!==scope.sellerId)continue
   const values=[...fields.map(k=>row[k]),row.feesAccrued??'0',row.feesFunded??'0']
   if(values.some(v=>typeof v!=='string'||!/^(0|[1-9]\d{0,23})$/.test(v))||
      values.reduce((n,v)=>n+BigInt(v),0n)!==BigInt(a.amountUnits)||
      (!funded&&row.pending!==a.amountUnits))throw Error('Inconsistent earnings.')
   const t=totals.get(plan.asset)??{pending:0n,available:0n,reserved:0n,paid:0n,refunded:0n}
   for(const k of fields)t[k]+=BigInt(row[k])
   totals.set(plan.asset,t)
  }
 }
 return [...totals].map(([asset,t])=>({asset,units:Object.fromEntries(fields.map(k=>[k,String(t[k])]))}))
}

// A project key, team membership, email or a matching seller ID in another
// project is never a seller login. Only a single active consent link qualifies.
export function sellerScopes(owner:string,links:SellerIdentityStore['links']){
 if(!owner?.trim())throw Error('Authentication required.')
 const unique=new Map<string,typeof links[number]|null>()
 for(const link of links){
  if(link.revokedAt!=null)continue
  const key=JSON.stringify([link.projectId,link.sellerId])
  unique.set(key,unique.has(key)?null:link)
 }
 return [...unique.values()].flatMap(l=>l&&l.owner===owner&&l.projectId&&l.sellerId&&Number.isSafeInteger(l.consentedAt)&&l.consentedAt>0
   ?[{projectId:l.projectId,sellerId:l.sellerId}]:[])
}


// Attribute released earnings to the verified collection date. Paid-out
// allocations remain earned. Pending funds and refunds are excluded.
export function earningsHistory(books:MarketplaceBook[],projectId:string,scope:Scope,archived:string[]=[]){
 const excluded=new Set(archived)
 const entries:{id:string;date:string;asset:string;units:string}[]=[]
 const seen=new Set<string>()
 for(const book of books){
  if(book.plan.projectId!==projectId||excluded.has(book.plan.paymentId))continue
  if(seen.has(book.plan.paymentId))throw Error('Duplicate payment')
  seen.add(book.plan.paymentId)
  const proof=book.collectionProof
  for(const {asset,units} of earningsByAsset([book],projectId,scope)){
   const earned=BigInt(units.available)+BigInt(units.reserved)+BigInt(units.paid)
   if(!earned)continue
   if(!proof||proof.evidenceId!==book.fundingEvidence||!Number.isSafeInteger(proof.verifiedAt)||proof.verifiedAt<1e12||proof.verifiedAt>8640000000000000)return null
   entries.push({id:book.plan.paymentId,date:new Date(proof.verifiedAt).toISOString(),asset,units:String(earned)})
  }
 }
 return entries
}
