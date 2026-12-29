import {createHash,randomUUID} from 'node:crypto'
import {marketplaceFields,marketplaceStorage,createMarketplaceApplication} from './application.js'
import {createMarketplacePrincipalResolver} from './authorization.js'
import {marketplaceReference} from './beneficiaries.js'
import {sellerScopes,earningsByAsset} from './earnings.js'
import {subaccounts} from './subaccounts.js'
import type {SellerIdentityStore} from './seller-identity.js'
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'
import {consumePocketPaymentApproval} from '../pocket/payment-security.js'
import {marketplaceAmountUnits} from '../../src/lib/marketplacePayments.js'
import {assertMarketplaceWithdrawalMinimum} from '../../src/lib/marketplaceWithdrawalPolicy.js'

type Intent={id:string;owner:string;credential:string;destination:string;expires:number;paymentId:string;quoteId:string;debit:string;phase:'quoting'|'ready'|'sending'|'submitted'|'failed'}
// A project must opt in with a dedicated server-side live credential.
// Never accept a credential, scope, role or destination address in a Pocket request.
function configuredKey(projectId:string,env:NodeJS.ProcessEnv){
 if(!/^dev_[a-z0-9]{8,64}$/i.test(projectId)||env.MARKETPLACE_INSTRUCTIONS_ENABLED!=='true')return
 const key=env['MARKETPLACE_SELLER_PAYOUT_KEY_'+projectId]?.trim()
 return key&&/^hpl_payout_[A-Za-z0-9_-]{16,220}$/.test(key)?key:undefined
}
export function sellerPayoutRoute(projectId:string,settlement:string|undefined,env=process.env){
 if(!configuredKey(projectId,env))return
 if(settlement==='wallet_usdc'&&env.MARKETPLACE_WALLET_WORKER_ENABLED==='true')return 'wallet'
 if(settlement==='cash_balance'&&env.MARKETPLACE_BANK_PAYOUTS_ENABLED==='true'&&env.MARKETPLACE_BANK_WORKER_ENABLED==='true')return 'bank'
}
const defaults={
 env:process.env,now:Date.now,ledger:marketplaceStorage.read,
 identities:()=>readDurableJson<SellerIdentityStore>('hashpaylink:marketplace-seller-identities:v1'),
 resolve:createMarketplacePrincipalResolver(),destination:subaccounts.destination,
 service:()=>createMarketplaceApplication(),approve:consumePocketPaymentApproval,
 read:(key:string)=>readDurableJson<Intent>(key),
 write:(key:string,fn:(i?:Intent)=>Intent)=>mutateDurableJson<Intent>(key,fn)
}
function fail(reason:string):never{throw Error(reason)}
export async function sellerWithdrawal(owner:string,body:unknown,approval:string,d=defaults){
 const action=(body as {action?:string})?.action
 if(action!=='options'&&action!=='quote'&&action!=='confirm')fail('unavailable')
 const input=marketplaceFields(body,['action','projectId','sellerId',...(action==='options'?[]:action==='quote'?['amount','beneficiaryId']:['id'])])
 const projectId=marketplaceReference(input.projectId),sellerId=marketplaceReference(input.sellerId)
 if(!/^psub_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(sellerId))fail('unavailable')
 const secret=configuredKey(projectId,d.env)
 if(!secret)fail('unavailable')
 const principal=await d.resolve(secret)
 if(!principal?.active||principal.projectId!==projectId||!principal.scopes.includes('marketplace:payout')||!principal.capabilities.includes('marketplace_payments'))fail('unavailable')
 const credential=principal.credentialId
 const verify=async()=>{
  const s=await d.identities()
  if(!s||!sellerScopes(owner,s.links).some(a=>a.projectId===projectId&&a.sellerId===sellerId))fail('unavailable')
  const accounts=s.subaccounts?.filter(a=>a.sellerId===sellerId&&a.projectId===projectId&&!a.closed)
  if(accounts?.length!==1)fail('unavailable')
  return accounts[0].settlement
 }
 const settlement=await verify()
 const bank=settlement==='cash_balance'
 if(!sellerPayoutRoute(projectId,settlement,d.env))fail('unavailable')
 const store=await d.ledger()
 if(!store)fail('unavailable')
 const key='hashpaylink:seller-withdrawal:v1:'+createHash('sha256').update(JSON.stringify([projectId,sellerId])).digest('hex')
 let previous=await d.read(key)
 if(previous?.phase==='sending'){
  const held=previous
  const found=store.books.find(b=>b.plan.projectId===projectId&&b.plan.paymentId===held.paymentId)?.operations.find(o=>o.id===held.id&&o.kind==='payout')
  if(found)previous=await d.write(key,i=>i?.id===held.id&&i.phase==='sending'?{...i,phase:'submitted'}:fail('busy'))
  else if(held.expires+60000>d.now())fail('busy')
  else previous=await d.write(key,i=>i?.id===held.id&&i.phase==='sending'?{...i,phase:'failed'}:fail('busy'))
 }
 const balance=earningsByAsset(store.books,projectId,{role:'seller',sellerId}).find(a=>a.asset==='USDC')?.units.available??'0'
 const destinations=(bank?store.bankBeneficiaries??[]:store.walletBeneficiaries??[]).filter(b=>b.projectId===projectId&&b.sellerId===sellerId&&b.network==='base'&&b.asset==='USDC'&&b.status==='active'&&b.kind===(bank?'bank':'wallet'))
 if(!destinations.length)fail('destination')
 const options=destinations.map(b=>({id:b.beneficiaryId,label:b.kind==='wallet'?b.address:'Bank account ending in '+b.last4}))
 if(action==='options')return {balance,options,route:bank?'bank':'wallet'}
 const id=action==='quote'?'psw_'+randomUUID():marketplaceReference(input.id)
 if(action==='confirm'&&(!previous||previous.owner!==owner||id!==previous.id||credential!==previous.credential))fail('expired')
 const beneficiaryId=action==='quote'?marketplaceReference(input.beneficiaryId):previous!.destination
 const matches=destinations.filter(b=>b.beneficiaryId===beneficiaryId)
 if(matches.length!==1)fail('destination')
 const check=async()=>{
  if(await verify()!==settlement)fail('unavailable')
  await d.destination(projectId,{sellerId,beneficiaryId,role:'seller',settlement})
 }
 await check()
 const service=d.service()
 const change=(phase:Intent['phase'],next:Partial<Intent>)=>d.write(key,i=>{
  if(!i||i.id!==id||i.owner!==owner||i.phase!==phase)fail('busy')
  return {...i,...next}
 })
 if(action==='quote'){
  const debit=marketplaceAmountUnits(input.amount as string)
  if(BigInt(debit)>BigInt(balance))fail('balance')
  assertMarketplaceWithdrawalMinimum(bank?'bank':'wallet',debit)
  await d.write(key,i=>{
   if(i?.phase==='sending'||(i?.phase==='quoting'&&i.expires>d.now()))fail('busy')
   return {id,owner,credential,destination:beneficiaryId,phase:'quoting',expires:d.now()+60000,debit,paymentId:'',quoteId:''}
  })
  try{
   const q=await service.createWithdrawalQuote(secret,{role:'seller',sellerId,beneficiaryId,operationId:id,amount:input.amount})
   if(q.sellerId!==sellerId||q.role!=='seller'||q.beneficiaryId!==beneficiaryId||q.operationId!==id||q.quotedDebitUnits!==debit||q.asset!=='USDC'||!Number.isSafeInteger(q.expiresAt)||q.expiresAt<=d.now())fail('expired')
   const isBank='ngnMinor' in q
   if(isBank!==bank|| (isBank?q.currency!=='NGN':matches[0].kind!=='wallet'||q.recipient.toLowerCase()!==matches[0].address.toLowerCase()))fail('destination')
   const net=isBank?q.conversionUnits:q.quotedRecipientUnits
   assertMarketplaceWithdrawalMinimum(bank?'bank':'wallet',net)
   if(BigInt(net)>BigInt(debit)||isBank&&!/^[1-9]\d*$/.test(q.ngnMinor))fail('unavailable')
   await change('quoting',{phase:'ready',paymentId:q.paymentId,quoteId:q.quoteId,expires:q.expiresAt})
   return {id,debit,fee:String(BigInt(debit)-BigInt(net)),receive:isBank?q.ngnMinor:net,currency:isBank?'NGN':'USDC',expires:q.expiresAt,destination:options.find(x=>x.id===beneficiaryId)!.label}
  }catch(e){await change('quoting',{phase:'failed'}).catch(()=>{});throw e}
 }
 const i=previous!
 if(i.phase==='submitted'){
  const op=store.books.find(b=>b.plan.projectId===projectId&&b.plan.paymentId===i.paymentId)?.operations.find(o=>o.id===id&&o.kind==='payout')
  if(!op)fail('unknown')
  return {status:op.status==='settled'?'settled':op.status==='failed'?'failed':'submitted',id}
 }
 if(i.phase!=='ready'||i.expires<=d.now())fail('expired')
 if(BigInt(i.debit)>BigInt(balance))fail('balance')
 if(!await d.approve(approval,owner))fail('approval')
 await change('ready',{phase:'sending'})
 try{
  await check()
  const result=await service.reserveWithdrawal(secret,id,{paymentId:i.paymentId,quoteId:i.quoteId,businessReference:id})
  if(result.operationId!==id)fail('unknown')
  await change('sending',{phase:'submitted'})
  return {id,status:result.status==='settled'?'settled':result.status==='failed'?'failed':'submitted'}
 }catch{
  // A lost response may follow a committed reservation. Reconcile by operation ID.
  const book=(await d.ledger())?.books.find(b=>b.plan.projectId===projectId&&b.plan.paymentId===i.paymentId)
  if(!book)fail('unknown')
  const op=book?.operations.find(o=>o.id===id&&o.kind==='payout')
  await change('sending',{phase:op?'submitted':'failed'})
  if(!op)fail('unknown')
  return {id,status:op.status==='settled'?'settled':op.status==='failed'?'failed':'submitted'}
 }
}
