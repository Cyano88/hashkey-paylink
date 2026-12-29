import {marketplaceBankReadiness} from '../marketplace/bank-readiness.js'
import {readMarketplaceRuntimeConfig} from '../marketplace/runtime.js'
import {sellerPayoutRoute} from '../marketplace/seller-withdrawal.js'
import {createHash} from 'node:crypto'
import {formatUnits} from 'viem'
import {createMarketplaceApplication,marketplaceStorage} from '../marketplace/application.js'
import {createMarketplacePrincipalResolver} from '../marketplace/authorization.js'
import {sellerScopes} from '../marketplace/earnings.js'
import {subaccounts} from '../marketplace/subaccounts.js'
import type {SellerIdentityStore} from '../marketplace/seller-identity.js'
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'
import {marketplaceAmountUnits} from '../../src/lib/marketplacePayments.js'
import {requirePocketBasicKyc} from './kyc-level.js'
import {readUnifiedXPayStore,type UnifiedXPayRecord} from './unified-xpay-store.js'

// Private merchant binding. No checkout can choose an address, commission or
// project credential. Recheck the seller link and destination on each attempt.
type Binding={projectId:string;sellerId:string;beneficiaryId:string;commissionBps:number;settlement:string;commissionBeneficiaryId?:string}
export type CashTerminal=Pick<UnifiedXPayRecord,'id'|'name'|'owner'|'version'|'cashAccount'|'deletedAt'>
export type XPayOrder={terminalId:string;version:number;projectId:string;paymentId:string;payer:string;merchant:string;checkoutId:string}
const prefix='pocket:xpay-cash:v1:'
export async function orderFor(id:string){
 if(!/^chk_[a-zA-Z0-9]{8,40}$/.test(id))reject()
 return readDurableJson<XPayOrder>(prefix+id)
}
const defaults={
 ready:async(projectId:string,settlement:string,commissionBps:number)=>{
  const settings=readMarketplaceRuntimeConfig(process.env)
  const env=process.env
  if(!await payoutReady(projectId,settlement,commissionBps,env,createMarketplacePrincipalResolver()))return false
  return !!process.env.PRIVATE_RPC_URL&&settings.projectIds.includes(projectId)&&
   !settings.blockers.some(x=>x!=='worker_disabled')
 },
 bind:async(binding:XPayOrder)=>mutateDurableJson<XPayOrder>(prefix+binding.checkoutId,old=>{
  if(old&&Object.entries(binding).some(([k,v])=>old[k as keyof XPayOrder]!==v))reject()
  return binding
 }),
 env:process.env,resolve:createMarketplacePrincipalResolver(),ledger:marketplaceStorage.read,
 identities:()=>readDurableJson<SellerIdentityStore>('hashpaylink:marketplace-seller-identities:v1'),
 service:createMarketplaceApplication,kyc:requirePocketBasicKyc,terminal:async(id:string)=>(await readUnifiedXPayStore()).checkouts.find(c=>c.id===id),
 destination:subaccounts.destination,
}
function reject():never{throw Object.assign(Error('Pocket Cash payments are not available for this business.'),{status:409})}
// Check both credentials before accepting money. Never expose payout secrets to the checkout.
export async function payoutReady(projectId:string,settlement:string,commissionBps:number,env:NodeJS.ProcessEnv,resolve:ReturnType<typeof createMarketplacePrincipalResolver>){
 const readiness=marketplaceBankReadiness(env)
 if(readiness.blockers.includes('gas_policy_not_configured'))return false
 if(settlement==='cash_balance'&&(readiness.status!=='enabled'||!/^[a-f0-9]{64}$/i.test(env.MARKETPLACE_BANK_ENCRYPTION_KEY?.trim()||'')))return false
 if(!sellerPayoutRoute(projectId,settlement,env)||commissionBps>0&&!sellerPayoutRoute(projectId,'wallet_usdc',env))return false
 const key=env['MARKETPLACE_SELLER_PAYOUT_KEY_'+projectId]?.trim()
 if(!key)return false
 const p=await resolve(key)
 return !!p?.active&&p.projectId===projectId&&p.scopes.includes('marketplace:payout')&&p.capabilities.includes('marketplace_payments')
}
export async function cashRoute(c:CashTerminal,d=defaults){
 const a:Binding|undefined=c.cashAccount
 if(!a||c.deletedAt||!c.owner||!/^dev_[a-z0-9]{8,64}$/i.test(a.projectId)||!/^psub_[a-f0-9-]{36}$/.test(a.sellerId))reject()
 const {projectId,sellerId,beneficiaryId}=a
 const env=d.env
 for(const flag of ['MARKETPLACE_POCKET_CASH_CHECKOUT','MARKETPLACE_COLLECTIONS_ENABLED','MARKETPLACE_GATEWAY_REVIEWS','POCKET_BUSINESS_REVENUE_V1','XPAY_GATEWAY_DELIVERY_ENABLED'])if(env[flag]!=='true')reject()
 const token=env['XPAY_COLLECTION_KEY_'+projectId]?.trim()
 if(!token||!/^hpl_xpay_[A-Za-z0-9_-]{16,220}$/.test(token))reject()
 const principal=await d.resolve(token)
 if(!principal?.active||principal.projectId!==projectId||!principal.scopes.includes('marketplace:create')||!principal.scopes.includes('marketplace:release')||!principal.capabilities.includes('marketplace_payments'))reject()
 const [s,store]=await Promise.all([d.identities(),d.ledger()])
 if(!s||!store||!sellerScopes(c.owner,s.links).some(x=>x.projectId===projectId&&x.sellerId===sellerId))reject()
 const accounts=s.subaccounts?.filter(x=>!x.closed&&x.projectId===projectId&&x.sellerId===sellerId)
 if(accounts?.length!==1)reject()
 const {settlement,commissionBps}=accounts[0]
 if(a.commissionBps!==commissionBps||a.settlement!==settlement||!await d.ready(projectId,settlement,commissionBps)||!Number.isInteger(commissionBps)||commissionBps<0||commissionBps>=10000)reject()
 async function verify(id:string,role:'seller'|'platform',method:'cash_balance'|'wallet_usdc'){
  const list=method==='cash_balance'?store!.bankBeneficiaries:store!.walletBeneficiaries
  if(list?.filter(b=>b.status==='active'&&b.projectId===projectId&&b.sellerId===sellerId&&b.beneficiaryId===id&&b.asset==='USDC'&&b.network==='base').length!==1)reject()
  await d.destination(projectId,{sellerId,beneficiaryId:id,role,settlement:method})
 }
 await verify(beneficiaryId,'seller',settlement)
 if(commissionBps&&a.commissionBeneficiaryId===beneficiaryId)reject()
 if(commissionBps)await verify(a.commissionBeneficiaryId||reject(),'platform','wallet_usdc')
 return {token,projectId,sellerId,beneficiaryId,commissionBps,settlement}
}
export async function cashReady(c:CashTerminal){
 if(!c.cashAccount)return false
 try{await cashRoute(c);return true}catch{return false}
}
export async function prepareXPayCash(owner:string,input:Record<string,unknown>,d=defaults){
 const {id,amount,key}=input
 if(!owner||typeof id!=='string'||!/^xp_[a-f0-9-]{36}$/.test(id)||typeof key!=='string'||!/^[-a-zA-Z0-9_]{16,80}$/.test(key)||
  typeof amount!=='string'||!/^(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/.test(amount)||Object.keys(input).some(k=>!['action','id','amount','key'].includes(k)))reject()
 const units=BigInt(marketplaceAmountUnits(amount))
 if(units<=0n)reject()
 const c=await d.terminal(id)
 if(!c||c.owner===owner||!c.cashAccount||c.destinationIds.length)reject()
 const {token,projectId,sellerId,beneficiaryId,commissionBps,settlement}=await cashRoute(c,d)
 await d.kyc(owner)
 const paymentId='xp_'+createHash('sha256').update(JSON.stringify([id,owner,key])).digest('hex')
 const fee=units*BigInt(commissionBps)/10000n
 const allocations=[{id:'merchant',sellerId,role:'seller',amount:formatUnits(units-fee,6),beneficiaryId,settlement}]
 if(fee)allocations.push({id:'commission',sellerId,role:'platform',amount:formatUnits(fee,6),beneficiaryId:c.cashAccount.commissionBeneficiaryId!,settlement:'wallet_usdc'})
 const service=d.service()
 const result=await service.createPayment(token,paymentId,{paymentId,amount,allocations})
 if(result.funded||result.plan.projectId!==projectId||result.plan.paymentId!==paymentId||result.plan.amountUnits!==String(units))reject()
 const live=await d.terminal(id)
 if(!live||live.deletedAt||live.owner!==c.owner||live.version!==c.version||JSON.stringify(live.cashAccount)!==JSON.stringify(c.cashAccount))reject()
 const checkout=await service.createCheckout(token,{paymentId,title:c.name,returnUrl:''})
 if(checkout.paymentId!==paymentId||checkout.asset!=='USDC'||checkout.network!=='base'||BigInt(marketplaceAmountUnits(checkout.amount))!==units||!/^chk_[a-zA-Z0-9]{8,40}$/.test(checkout.checkoutId)||!/^\/pay\/c\/chk_[a-zA-Z0-9]{8,40}\?attempt=[a-zA-Z0-9_-]{1,80}$/.test(checkout.checkoutUrl)||!checkout.checkoutUrl.startsWith('/pay/c/'+checkout.checkoutId+'?'))reject()
 const binding={terminalId:c.id,version:c.version||0,projectId,paymentId,payer:owner,merchant:c.owner,checkoutId:checkout.checkoutId}
 await d.bind(binding)
 return {ok:true,checkoutId:checkout.checkoutId}
}

// The device receives only a display name, commission and a selection key.
// Reconstruct the binding from authorized records on creation. A changed
// commission, route, name or beneficiary invalidates the selection.
async function choices(owner:string,d=defaults){
 if(!owner.trim())reject()
 const s=await d.identities()
 if(!s)return []
 const scopes=sellerScopes(owner,s.links)
 const candidates=(s.subaccounts??[]).filter(a=>!a.closed&&a.name.trim()&&a.market.trim()&&
  scopes.some(x=>x.projectId===a.projectId&&x.sellerId===a.sellerId)&&
  d.env['XPAY_COLLECTION_KEY_'+a.projectId])
 if(!candidates.length)return []
 const store=await d.ledger()
 if(!store)return []
 const result:Array<{display:{key:string;name:string;market:string;commissionBps:number};binding:Binding}>=[]
 for(const a of candidates){
  const {projectId,sellerId,settlement,commissionBps,name,market}=a
  const eligible=async(role:'seller'|'platform')=>{
   const method=role==='seller'?settlement:'wallet_usdc'
   const list=method==='cash_balance'?store.bankBeneficiaries:store.walletBeneficiaries
   const ids:string[]=[]
   for(const b of list??[]){
    if(b.projectId!==projectId||b.sellerId!==sellerId||b.status!=='active'||b.network!=='base'||b.asset!=='USDC'||b.kind!==(method==='cash_balance'?'bank':'wallet'))continue
    try{await d.destination(projectId,{sellerId,beneficiaryId:b.beneficiaryId,role,settlement:method},s)}
    catch{continue}
    ids.push(b.beneficiaryId)
   }
   return ids.length===1?ids[0]:undefined
  }
  const beneficiaryId=await eligible('seller')
  if(!beneficiaryId)continue
  const commissionBeneficiaryId=commissionBps?await eligible('platform'):undefined
  if(commissionBps&&!commissionBeneficiaryId)continue
  const binding={projectId,sellerId,beneficiaryId,commissionBeneficiaryId,commissionBps,settlement}
  try{
   await cashRoute({owner,cashAccount:binding,id:'',name},{...d,identities:async()=>s,ledger:async()=>store})
  }catch{continue}
  const key=createHash('sha256').update(JSON.stringify([owner,binding,name,market,commissionBps,settlement])).digest('hex')
  result.push({display:{key,name,market,commissionBps},binding})
 }
 return result
}
export async function merchantAccounts(owner:string,d=defaults){
 return (await choices(owner,d)).map(c=>c.display)
}
export async function merchantBinding(owner:string,key:unknown,d=defaults){
 if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))reject()
 const matching=(await choices(owner,d)).filter(c=>c.display.key===key)
 if(matching.length!==1)reject()
 return matching[0].binding
}
