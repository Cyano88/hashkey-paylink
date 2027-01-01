import {createHash,randomUUID} from 'node:crypto'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {marketplaceAmountUnits} from '../../src/lib/marketplacePayments.js'
import type {SellerIdentityStore as Store} from './seller-identity.js'
import type {AllocationInput} from './accounting.js'
import type {VerifiedLinkUser} from '../privy-circle-link.js'

type Project={website?:string;brandImageUrl?:string;id:string;ownerId:string;name:string;capabilities?:string[];operationalStatus?:string;removal?:unknown}
export type Subaccount={
 projectId:string;issuer:string;market:string;sellerId:string;target:string;name:string
 settlement:'wallet_usdc'|'cash_balance';commissionBps:number;expires:number;closed?:boolean
}
const key='hashpaylink:marketplace-seller-identities:v1'
const managedId=(sellerId:string)=>/^psub_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(sellerId)
const defaults={
 walletOwner:async(id:string,beneficiaryId:string)=>{
  const ledger=await readDurableJson<import('./repository.js').MarketplaceStore>('hashpaylink:marketplace-accounting-foundation:v1')
  const b=ledger?.walletBeneficiaries?.find(x=>x.projectId===id&&x.beneficiaryId===beneficiaryId&&x.status==='active')
  if(!b)return deny()
  return (await import('../privy-circle-link.js')).findPaymentOwnerByAddress('base',b.address)
 },
 read:()=>readDurableJson<Store>(key),
 write:(fn:(s:Store)=>Store)=>mutateDurableJson<Store>(key,s=>fn(s??{sessions:[],links:[]})),
 projects:async()=> (await readDurableJson<{projects:Record<string,Project>}>((process.env.DEVELOPER_PROJECT_STORE_KEY??'hashpaylink:developer-projects:v1').trim()))?.projects??{},
 now:Date.now
}
const target=(id:string,email:string)=>createHash('sha256').update(JSON.stringify([id,email.trim().toLowerCase()])).digest('hex')
function deny():never{throw Error('Marketplace authorization denied.')}
function invalid():never{throw Error('Invalid subaccount.')}
function active(p:Project|undefined,id:string){
 return !!p&&p.id===id&&!!p.ownerId&&!p.removal&&p.operationalStatus!=='suspended'&&p.capabilities?.length===1&&p.capabilities[0]==='marketplace_payments'
}
// Use only the marketplace's saved, same-origin image. Never accept artwork in an invitation request.
function invitationBrand(p:Project){
 try{
  if(!p.website||!p.brandImageUrl)return {}
  const site=new URL(p.website),image=new URL(p.brandImageUrl)
  if(site.protocol!=='https:'||site.username||site.password||site.origin!==image.origin||
   image.username||image.password||!/[.](png|webp|jpe?g)$/i.test(image.pathname))return {}
  return {brandImageUrl:image.href}
 }catch{return {}}
}
function link(s:Store,a:Subaccount){
 const links=s.links.filter(l=>l.sellerId===a.sellerId&&l.projectId===a.projectId)
 if(links.length>1)return deny()
 return links[0]
}
export function createSubaccounts(d=defaults){
 function view(s:Store,a:Subaccount){
  const l=link(s,a)
  const status=l?l.revokedAt?'Inactive':'Connected':a.closed?'Closed':a.expires<=d.now()?'Expired':'Pending'
  return {createdAt:a.expires-7*86400000,projectId:a.projectId,projectName:a.market,sellerId:a.sellerId,name:a.name,commissionBps:a.commissionBps,settlement:a.settlement,status}
 }
 async function project(id:string,owner?:string){
  const p=(await d.projects())[id]
  if(!active(p,id)||owner!==undefined&&p.ownerId!==owner)deny()
  return p
 }
 async function create(id:string,v:Record<string,unknown>,owner?:string){
  const p=await project(id,owner)
  const {name,email,commissionBps,settlement}=v
  if(typeof name!=='string'||!name.trim()||name.length>70||/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name)||
    typeof email!=='string'||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())||
    typeof commissionBps!=='number'||!Number.isInteger(commissionBps)||commissionBps<0||commissionBps>=10000||
    settlement!=='wallet_usdc'&&settlement!=='cash_balance')return invalid()
  const a:Subaccount={name:name.trim(),commissionBps,settlement,target:target(id,email),issuer:p.ownerId,market:p.name,projectId:id,sellerId:'psub_'+randomUUID(),expires:d.now()+7*86400000}
  const store=await d.write(s=>{
   const rows=s.subaccounts??=[]
   const old=rows.find(r=>r.projectId===id&&r.target===a.target)
   if(old){
    if(old.issuer!==p.ownerId||old.closed||link(s,old)?.revokedAt)throw Error('Subaccount already exists.')
    if(old.expires>d.now()||link(s,old)){
     if(old.name!==a.name||old.settlement!==settlement||old.commissionBps!==commissionBps)throw Error('Subaccount already exists.')
     return s
    }
    rows.splice(rows.indexOf(old),1)
   }
   if(rows.length>=10000||rows.filter(r=>r.projectId===id).length>=1000)throw Error('Subaccount capacity reached.')
   rows.push(a)
   return s
  })
  return view(store,store.subaccounts!.find(r=>r.projectId===id&&r.target===a.target)!)
 }
 async function invitations(user:VerifiedLinkUser){
   if(!user.userId||!user.emailVerifiedAt||!user.email)return []
   const email=user.email
   const s=await d.read()
   if(!s?.subaccounts)return []
   const digests=new Map<string,string>(),now=d.now()
   const rows=s.subaccounts.filter(a=>{
    if(a.closed||a.expires<=now)return false
    const digest=digests.get(a.projectId)??target(a.projectId,email)
    digests.set(a.projectId,digest)
    return a.target===digest&&!link(s,a)
   })
   if(!rows.length)return []
   const projects=await d.projects()
   return rows.filter(a=>{
    const p=projects[a.projectId]
    return active(p,a.projectId)&&p.ownerId===a.issuer&&p.name===a.market
   }).map(a=>({...view(s,a),...invitationBrand(projects[a.projectId])}))
  }
 async function mobile(user:VerifiedLinkUser,body:unknown){
  if(!user.userId||!body||typeof body!=='object'||Array.isArray(body))return deny()
  const {action,projectId,sellerId,...v}=body as Record<string,unknown>
  if(action==='create'||action==='list'){
   if(typeof projectId!=='string'||sellerId!==undefined)return invalid()
   if(action==='create'){
    if(Object.keys(v).some(k=>!['name','email','commissionBps','settlement'].includes(k)))invalid()
    return create(projectId,v,user.userId)
   }
   const p=await project(projectId,user.userId),s=await d.read()
   return s?.subaccounts?.filter(a=>a.projectId===p.id&&a.issuer===p.ownerId).map(a=>view(s,a))??[]
  }
  if(!user.email||!user.emailVerifiedAt)return action==='invitations'?[]:deny()
  const email=user.email
  const matches=(a:Subaccount)=>a.target===target(a.projectId,email)&&!a.closed&&a.expires>d.now()
  if(action==='invitations')return invitations(user)
  if(typeof sellerId!=='string'||action!=='accept'&&action!=='decline'||action==='accept'&&v.consent!==true)return invalid()
  const a=(await d.read())?.subaccounts?.find(x=>x.sellerId===sellerId)
  if(!a||a.target!==target(a.projectId,email)||(await project(a.projectId,a.issuer)).name!==a.market)return deny()
  await d.write(s=>{
   const row=s.subaccounts?.find(x=>x.sellerId===sellerId)
   if(!row||row.target!==a.target||row.projectId!==a.projectId||row.issuer!==a.issuer)return deny()
   const prior=link(s,row)
   if(prior)return action==='accept'&&!prior.revokedAt&&prior.owner===user.userId?s:deny()
   if(!matches(row))deny()
   if(action==='decline')row.closed=true
   else s.links.push({projectId:a.projectId,sellerId,owner:user.userId,consentedAt:d.now()})
   return s
  })
  return {sellerId}
 }
 async function destination(id:string,r:Pick<AllocationInput,'sellerId'|'settlement'|'beneficiaryId'|'role'>,state?:Store){
  if(!managedId(r.sellerId))return
  const s=state??await d.read()
  const a=s?.subaccounts?.find(x=>x.sellerId===r.sellerId&&x.projectId===id)
  if(!s||!a||a.closed||view(s,a).status!=='Connected')return deny()
  if(!state)await project(id,a.issuer)
  if(r.role==='seller'&&r.settlement!==a.settlement)invalid()
  if(r.settlement==='cash_balance'){
   // The bank verifier binds a bank account to the seller, never to the platform.
   if(r.role!=='seller')invalid()
   return
  }
  const expected=r.role==='seller'?link(s,a)?.owner:a.issuer
  if(!expected||await d.walletOwner(id,r.beneficiaryId)!==expected)deny()
 }
 async function validate(id:string,rows:AllocationInput[]){
  const managed=rows.filter(r=>managedId(r.sellerId))
  if(!managed.length)return
  if(managed.length!==rows.length)invalid()
  const [p,s]=await Promise.all([project(id),d.read()])
  const checked=new Set<string>()
  for(const sellerId of new Set(rows.map(r=>r.sellerId))){
   const a=s?.subaccounts?.find(x=>x.sellerId===sellerId&&x.projectId===id)
   if(!s||!a||a.issuer!==p.ownerId||a.closed||view(s,a).status!=='Connected')return deny()
   let gross=0n,fee=0n
   for(const r of rows.filter(r=>r.sellerId===sellerId)){
    const units=BigInt(marketplaceAmountUnits(r.amount))
    gross+=units
    if(r.role==='platform')fee+=units
    const k=JSON.stringify([sellerId,r.role,r.settlement,r.beneficiaryId])
    if(!checked.has(k)){await destination(id,r,s);checked.add(k)}
   }
   if(fee!==gross*BigInt(a.commissionBps)/10000n)invalid()
  }
 }
 return {create,mobile,validate,destination,invitations}
}
export const subaccounts=createSubaccounts()
