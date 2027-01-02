import {getAddress,zeroAddress,type Address} from 'viem'
import {createHash,randomUUID} from 'node:crypto'
import type {Request} from 'express'
import type {CircleUserWallet} from './circle-solana-email.js'
import {requireCircleGasStationEvmWallet} from './circle-evm-gas-station.js'
import {mutateDurableJson,readDurableJson} from './render-durable-store.js'

type Project={projectId:string;owner:string;profile:string;recipient:string;refundAddress?:string}
type Link={privyUserId:string;chain:string;circleWalletAddress:string;circleWalletId:string}
type Destination={address:Address;walletId:string;owner:string;profile:string}
type Registry=Record<string,Destination>
const key='hashpaylink:business:base-depositors:v1'
const scope=(p:Project)=>createHash('sha256').update(JSON.stringify([p.owner,p.profile])).digest('hex')
export const businessRef=(p:Project)=>'pocket-biz-'+scope(p).slice(0,32)
function ensure(ok:unknown):asserts ok{if(!ok)throw Error('Verified Business Gateway destination required.')}
function distinct(p:Project,d:Destination,personal:Link|null,agent:Link|null){
 ensure(personal&&personal.privyUserId===p.owner&&personal.chain==='base'&&personal.circleWalletId&&
  d.owner===p.owner&&d.profile===p.profile&&d.address===getAddress(p.recipient)&&d.address!==zeroAddress&&d.walletId)
 if(p.refundAddress)ensure(getAddress(p.refundAddress)!==d.address)
 for(const link of [personal,agent])if(link)ensure(link.circleWalletId!==d.walletId&&getAddress(link.circleWalletAddress)!==d.address)
}
export function proveDestination(p:Project,personal:Link|null,agent:Link|null,wallets:CircleUserWallet[]):Destination{
 // The same user-scoped Circle response must contain the existing Pocket wallet and the new address.
 ensure(personal&&wallets.some(w=>w.blockchain==='BASE'&&w.id===personal.circleWalletId&&
  getAddress(w.address)===getAddress(personal.circleWalletAddress)))
 const address=getAddress(p.recipient)
 const matches=wallets.filter(w=>w.blockchain==='BASE'&&getAddress(w.address)===address)
 ensure(matches.length===1&&matches[0].refId===businessRef(p)&&matches[0].state==='LIVE'&&matches[0].custodyType==='ENDUSER')
 const walletId=matches[0].id
 requireCircleGasStationEvmWallet({chain:'base',walletId,walletAddress:address,wallets})
 const d={owner:p.owner,profile:p.profile,address,walletId}
 distinct(p,d,personal,agent)
 return d
}
export function registerDestination(registry:Registry={},p:Project,d:Destination){
 const id=scope(p)
 for(const [other,item] of Object.entries(registry)){
  if(other===id)ensure(item.address===d.address&&item.walletId===d.walletId&&item.owner===p.owner&&item.profile===p.profile)
  else ensure(item.address!==d.address&&item.walletId!==d.walletId)
 }
 return {...registry,[id]:d}
}
async function links(p:Project){
 const {circleLinkKey,readCircleLink}=await import('./privy-circle-link.js')
 return Promise.all(['payment','agent'].map(purpose=>readCircleLink(circleLinkKey(p.owner,'base',purpose))))
}
// Owner setup only. Never persist user tokens.
export async function enrollBaseDestination(req:Request,id:string,userToken:string){
 const {standaloneBaseBusiness,verifyDeveloperProjectOwner}=await import('./developer-projects.js')
 const actor=await verifyDeveloperProjectOwner(req,id)
 const p=await standaloneBaseBusiness(id)
 ensure(p&&p.owner===actor.ownerId&&p.projectId===actor.id&&
  createHash('sha256').update(p.owner).digest('hex')==='f4a0a8225e10b5a89114862ddecbd73d63703e01ce4de2be80423263de1cefcc'&&p.profile==='business_'+p.projectId)
 const {listCircleInventory}=await import('./circle-solana-email.js')
 const [[personal,agent],wallets]=await Promise.all([links(p),listCircleInventory(userToken,'base')])
 const found=wallets.filter(w=>w.refId===businessRef(p))
 ensure(found.length===1)
 const d=proveDestination({...p,recipient:found[0].address},personal,agent,wallets)
 await mutateDurableJson<Registry>(key,current=>registerDestination(current,p,d))
 return {address:d.address,configured:getAddress(p.recipient)===d.address}
}
export async function registeredBaseDestination(id:string){
 const {standaloneBaseBusiness,resolveCheckoutSelectionPolicy}=await import('./developer-projects.js')
 const [p,policy]=await Promise.all([standaloneBaseBusiness(id),resolveCheckoutSelectionPolicy(id)])
 ensure(p&&policy&&policy.ownerId===p.owner&&policy.partnerId===p.projectId)
 const routes=policy.settlementMode==='ngn'?policy.stablecoinPaymentOptions:policy.paymentOptions
 ensure(routes?.some(o=>o.network==='base'&&getAddress(o.recipient)===getAddress(p.recipient)))
 const [store,[personal,agent]]=await Promise.all([readDurableJson<Registry>(key),links(p)])
 const d=store?.[scope(p)]
 ensure(d)
 distinct(p,d,personal,agent)
 return d.address
}

// Owner calls again after completing the Circle challenge. Never infer an address
// from list order. The live project recipient must be configured separately.
export async function prepareBusinessWallet(req:Request,id:string,userToken:string){
 const {standaloneBaseBusiness,verifyDeveloperProjectOwner}=await import('./developer-projects.js')
 const actor=await verifyDeveloperProjectOwner(req,id)
 const p=await standaloneBaseBusiness(id)
 ensure(p&&p.owner===actor.ownerId&&p.projectId===actor.id&&
  createHash('sha256').update(p.owner).digest('hex')==='f4a0a8225e10b5a89114862ddecbd73d63703e01ce4de2be80423263de1cefcc'&&p.profile==='business_'+p.projectId)
 const {listCircleInventory,createBusinessWalletChallenge}=await import('./circle-solana-email.js')
 const [[personal,agent],wallets,registry]=await Promise.all([links(p),listCircleInventory(userToken,'base'),readDurableJson<Registry>(key)])
 ensure(personal&&personal.privyUserId===p.owner&&wallets.some(w=>w.blockchain==='BASE'&&
  w.state==='LIVE'&&w.custodyType==='ENDUSER'&&w.id===personal.circleWalletId&&
  getAddress(w.address)===getAddress(personal.circleWalletAddress)))
 const ref=businessRef(p),found=wallets.filter(w=>w.refId===ref)
 if(found.length){
  ensure(found.length===1)
  const address=getAddress(found[0].address)
  const d=proveDestination({...p,recipient:address},personal,agent,wallets)
  registerDestination(registry,p,d)
  return {address,enrolled:!!registry?.[scope(p)],configured:!!registry?.[scope(p)]&&getAddress(p.recipient)===address}
 }
 ensure(!registry?.[scope(p)]&&wallets.length<50)
 const intent=await mutateDurableJson<{uuid:string}>(key+':create:'+scope(p),old=>old??{uuid:randomUUID()})
 return {challengeId:await createBusinessWalletChallenge(userToken,ref,intent.uuid)}
}

// Read the enrolled depositor even before checkout routing is enabled.
// No creation challenge, client-supplied address, or Personal wallet fallback.
export async function readBusinessGatewayBalance(address:Address){
 const url=new URL('/v1/balances','https://gateway-api.circle.com')
 const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
  headers:{'Content-Type':'application/json',Accept:'application/json'},
  body:JSON.stringify({token:'USDC',sources:[{domain:6,depositor:address}]})})
 ensure(response.ok)
 const body=await response.json()
 ensure(body?.token==='USDC'&&Array.isArray(body.balances)&&body.balances.length===1)
 const row=body.balances[0]
 ensure(row?.domain===6&&getAddress(row.depositor)===address&&typeof row.balance==='string'&&/^\d{1,30}(?:\.\d{1,6})?$/.test(row.balance))
 return row.balance as string
}

export async function readBusinessWallet(req:Request,id:string){
 const {standaloneBaseBusiness,verifyDeveloperProjectOwner}=await import('./developer-projects.js')
 const actor=await verifyDeveloperProjectOwner(req,id)
 const p=await standaloneBaseBusiness(id)
 ensure(p&&p.owner===actor.ownerId&&p.projectId===actor.id&&
  createHash('sha256').update(p.owner).digest('hex')==='f4a0a8225e10b5a89114862ddecbd73d63703e01ce4de2be80423263de1cefcc'&&p.profile==='business_'+p.projectId)
 const store=await readDurableJson<Registry>(key)
 const d=store?.[scope(p)]
 if(!d)return {enrolled:false}
 const [personal,agent]=await links(p)
 distinct({...p,recipient:d.address},d,personal,agent)
 const balance=await readBusinessGatewayBalance(d.address).catch(()=>null)
 return {enrolled:true,balance}
}
