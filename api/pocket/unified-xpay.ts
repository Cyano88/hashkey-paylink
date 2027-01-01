import {cashReady,prepareXPayCash,merchantBinding,merchantAccounts} from './xpay-cash.js'
import {prepareXPayHostedPayment,readXPayHostedHistory} from './xpay-hosted-payment.js'
import {listXPayHostedDestinations,xpayHostedEnabled,XPAY_HOSTED_NETWORKS} from './xpay-hosted-destinations.js'
import {configureXPayCoin,validateXPayCoinNetworks} from './xpay-coin-configuration.js'
import {isValidSolanaAddress} from '../../src/lib/solanaAddress.js'
import {normalizeXPayAcceptance,reconcileXPayAcceptance,xpayAcceptedDestinations} from '../../src/pocket/lib/xpayAcceptance.js'
import {isAddress} from 'viem'
import {requirePocketBasicKyc} from './kyc-level.js'
import {xpayStockHistory,xpayStockTotals} from '../../src/pocket/lib/pocketXPayStockHistory.js'
import {retirePosQr} from './pos-retirement.js'
import {ownsTerminalSetupKey} from './unified-xpay-store.js'
import {UNIFIED_XPAY_KEY as KEY,readUnifiedXPayStore as read,type UnifiedXPayRecord as Record,type UnifiedXPayStore as Store} from './unified-xpay-store.js'
import type {Request,Response} from 'express'
import {randomUUID} from 'node:crypto'
import {circleLinkKey,readCircleLink,verifiedPrivyUser} from '../privy-circle-link.js'
import {mutateDurableJson} from '../render-durable-store.js'
import {readPocketXPayReceivingAccount,createNgPosMerchant,ownedPosSetupKeys,ownedPosSetupKey,ownsPocketPosQr,listPocketXPayPosDestinations,listPocketUnifiedXPayPosPayments} from '../ng-pos.js'
import {ownedStockSetupKeys,ownedStockSetupKey,listPocketXPayStockDestinations,listPocketUnifiedXPayStockPayments} from './xpay.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {validateXPayDestinations,type XPayCheckout,type XPayDestination} from '../../src/pocket/lib/pocketUnifiedXPay.js'
const available=async(owner:string):Promise<XPayDestination[]> => (await Promise.all([listPocketXPayPosDestinations(owner),listPocketXPayStockDestinations(owner),listXPayHostedDestinations(owner)])).flat()
async function publicCheckout(c:Record):Promise<XPayCheckout>{
 const current=await available(c.owner)
 // Do not silently change a checkout when an underlying receiving setup changes.
 if(!c.destinationIds.length)throw Object.assign(Error('This terminal is not accepting payments yet.'),{status:409})
 const activeIds=c.destinationIds.filter(id=>{const d=current.find(d=>d.id===id);return d?.kind!=='xstocks'&&(!d?.adapter||xpayHostedEnabled(d.adapter))})
 if(!activeIds.length)throw Object.assign(Error('This terminal is not accepting payments yet.'),{status:409})
 const destinations=validateXPayDestinations(activeIds,current)
 if(destinations.some(d=>d.revision!==c.revisions[c.destinationIds.indexOf(d.id)]))throw Object.assign(Error('Receiving options changed. Reopen this terminal before paying.'),{status:409})
 const acceptance=normalizeXPayAcceptance(c.acceptance?{...c.acceptance,routes:c.acceptance.routes.filter(r=>activeIds.includes(r.destinationId))}:undefined,destinations)
 return {id:c.id,name:c.name,createdAt:c.createdAt,version:c.version||0,acceptance,destinations:xpayAcceptedDestinations(destinations,acceptance)}
}
export default async function handler(req:Request,res:Response){
 res.setHeader('Cache-Control','no-store')
 try{
  if(req.method==='GET'){
   const id=String(req.query.id||'')
   if(!/^xp_[0-9a-f-]{36}$/.test(id))return res.status(400).json({ok:false,error:'Invalid XPay QR.'})
   const c=(await read()).checkouts.find(c=>c.id===id&&!c.deletedAt)
   if(!c)return res.status(404).json({ok:false,error:'This QR is no longer available.'})
   if(c.cashAccount)return res.json({ok:true,checkout:{id:c.id,name:c.name,createdAt:c.createdAt,destinations:[],cashReady:await cashReady(c)}})
   return res.json({ok:true,checkout:await publicCheckout(c)})
  }
  if(req.method!=='POST')return res.sendStatus(405)
  const identity=await verifiedPrivyUser(req),owner=identity.userId,b=req.body||{}
  if(['cash-review','cash-signing','cash-submit','cash-status'].includes(b.action)){
   const {xpayPayment}=await import('./xpay-payment.js')
   return res.json(await xpayPayment(owner,b,String(req.headers['x-pocket-payment-approval']||'')))
  }
  if(b.action==='prepare-cash')return res.json(await prepareXPayCash(owner,b))
  if(b.action==='cash-accounts')return res.json({ok:true,accounts:await merchantAccounts(owner)})
  if(b.action==='cash-create'){
   const name=typeof b.name==='string'?b.name.trim():''
   if(!name||name.length>60||/[<>\u0000-\u001f]/.test(name)||typeof b.key!=='string'||!/^[-a-zA-Z0-9]{16,80}$/.test(b.key)||Object.keys(b).some(k=>!['action','key','name','account'].includes(k)))return res.status(400).json({ok:false,error:'Enter a business name.'})
   await requirePocketBasicKyc(owner)
   const cashAccount=await merchantBinding(owner,b.account)
   const next:Record={id:'xp_'+randomUUID(),key:b.key,owner,name,cashAccount,createdAt:Date.now(),version:1,destinationIds:[],revisions:[]}
   if(!await cashReady(next))return res.status(409).json({ok:false,error:'Business Cash is not ready for payments.'})
   const saved=await mutateDurableJson<Store>(KEY,current=>{
    const s=current||{checkouts:[]}
    const prior=s.checkouts.find(c=>c.owner===owner&&c.key===b.key)
    if(prior){
     if(prior.deletedAt||prior.name!==name||JSON.stringify(prior.cashAccount)!==JSON.stringify(cashAccount))throw Object.assign(Error('Create a new checkout.'),{status:409})
     return s
    }
    if(s.checkouts.filter(c=>c.owner===owner&&!c.deletedAt).length>=20)throw Object.assign(Error('You can have up to 20 active terminals.'),{status:400})
    s.checkouts.push(next)
    return s
   })
   const c=saved.checkouts.find(c=>c.owner===owner&&c.key===b.key)!
   return res.json({ok:true,checkout:{id:c.id,name:c.name,createdAt:c.createdAt,version:c.version,destinations:[],cashReady:true}})
  }
  if(b.action==='cash-directory'){
   const owned=(await read()).checkouts.filter(c=>c.owner===owner&&!c.deletedAt)
   const checkouts=await Promise.all(owned.map(async c=>({id:c.id,name:c.name,createdAt:c.createdAt,version:c.version||0,destinations:[],cashReady:await cashReady(c)})))
   return res.json({ok:true,checkouts,destinations:[],standaloneIds:[]})
  }
  if(['begin-setup','setup-usdc','configure','configure-coin','prepare-hosted'].includes(b.action)){
   const terminal=(await read()).checkouts.find(c=>c.id===b.id)
   if(terminal?.cashAccount)return res.status(409).json({ok:false,error:'This checkout only accepts Pocket Cash.'})
  }
  if(b.action==='bank-delete'){
   const id=typeof b.id==='string'?b.id:''
   if(!id||!await ownsPocketPosQr(owner,id))return res.status(404).json({ok:false,error:'QR not found.'})
   if(!await consumePocketPaymentApproval(String(req.headers['x-pocket-payment-approval']||''),owner))return res.status(403).json({ok:false,error:'Confirm with your PIN or fingerprint.'})
   return res.json({ok:true,deletedAt:await retirePosQr(owner,id)})
  }
  if(b.action==='prepare-hosted')return res.json(await prepareXPayHostedPayment(req,owner,b))
  if(b.action==='configure-coin'){
   const c=(await read()).checkouts.find(c=>c.id===b.id&&c.owner===owner&&!c.deletedAt)
   if(!c)return res.status(404).json({ok:false,error:'Terminal not found.'})
   if(b.version!==(c.version||0))return res.status(409).json({ok:false,error:'This terminal changed. Reopen it before saving.'})
   const input=validateXPayCoinNetworks(b.asset,b.networks)
   if(!await consumePocketPaymentApproval(String(req.headers['x-pocket-payment-approval']||''),owner))return res.status(403).json({ok:false,error:'Confirm with your PIN or fingerprint.'})
   const current=(await available(owner)).filter(d=>c.destinationIds.includes(d.id))
   return res.json({ok:true,checkout:await configureXPayCoin(req,c,current,input)})
  }
  if(b.action==='receiving-account'){
   const c=(await read()).checkouts.find(c=>c.id===b.id&&c.owner===owner&&!c.deletedAt)
   if(!c)return res.status(404).json({ok:false,error:'Terminal not found.'})
   const bank=(await available(owner)).find(d=>d.kind==='bank'&&c.destinationIds.includes(d.id))
   if(!bank)return res.status(404).json({ok:false,error:'Receiving account not found.'})
   return res.json({ok:true,account:await readPocketXPayReceivingAccount(owner,bank.id)})
  }
  if(b.action==='mine'){
   const destinations=await available(owner)
   const records=(await read()).checkouts
   const proofs=Object.assign({},...await Promise.all([ownedPosSetupKeys(owner),ownedStockSetupKeys(owner)]))
   const standaloneIds=destinations.filter(d=>!d.adapter&&!records.some(c=>c.destinationIds.includes(d.id)||c.pastDestinations?.some(p=>p.id===d.id)||c.setupKeys?.some(k=>k.key===proofs[d.id]))).map(d=>d.id)
   const checkouts=records.filter(c=>c.owner===owner&&!c.deletedAt).map(c=>({id:c.id,name:c.name,createdAt:c.createdAt,version:c.version||0,acceptance:c.acceptance,destinations:c.destinationIds.flatMap(id=>destinations.filter(d=>d.id===id))}))
   const summaries=checkouts.map(c=>({...c,cashConfigured:records.some(r=>r.owner===owner&&r.id===c.id&&!!r.cashAccount)}))
   return res.json({ok:true,destinations,checkouts:summaries,standaloneIds,hostedNetworks:XPAY_HOSTED_NETWORKS.filter(xpayHostedEnabled)})
  }
  if(b.action==='history'){
   const c=b.id?(await read()).checkouts.find(c=>c.id===b.id&&c.owner===owner):undefined
   if(b.id&&!c)return res.status(404).json({ok:false,error:'QR not found.'})
   const payments=(await Promise.all([listPocketUnifiedXPayPosPayments(owner,c?.id,c?.legacyDestinationIds),listPocketUnifiedXPayStockPayments(owner,c?.id,c?.legacyDestinationIds),readXPayHostedHistory(owner,c?.id)])).flat().sort((a,b)=>b.createdAt-a.createdAt)
   const scoped=b.rail==='xstocks'?xpayStockHistory(payments):b.rail==='stablecoins'?payments.filter(p=>p.rail==='stablecoins'):payments
   return res.json({ok:true,payments:scoped.slice(0,200),stockTotals:xpayStockTotals(scoped)})
  }
  if(b.action==='create'||b.action==='adopt'){
   const adopting=b.action==='adopt',destinations=adopting?await available(owner):[]
   const destination=adopting?destinations.find(d=>d.id===b.destinationId):undefined
   if(adopting&&destination?.adapter)return res.status(409).json({ok:false,error:'Configure this network inside its business terminal.'})
   if(adopting&&destination?.kind==='xstocks')return res.status(409).json({ok:false,error:'Stock QR payments are no longer supported.'})
   if(adopting&&!destination)return res.status(404).json({ok:false,error:'Terminal not found.'})
   const name=adopting?destination!.name:String(b.name||'').trim(),key=adopting?'adopt-'+destination!.id:String(b.key||'')
   if(!name||name.length>60||/[<>\u0000-\u001f]/.test(name)||(!adopting&&!/^[a-zA-Z0-9-]{16,80}$/.test(key)))return res.status(400).json({ok:false,error:'Enter a business name.'})
   if(!adopting&&Array.isArray(b.destinationIds)&&b.destinationIds.length)return res.status(400).json({ok:false,error:'Create a terminal, then set up its own receiving options.'})
   const adoptionKey=destination?(destination.kind==='xstocks'?await ownedStockSetupKey(owner,destination.id):await ownedPosSetupKey(owner,destination.id)):undefined
   let checkout:Record|undefined
   await mutateDurableJson<Store>(KEY,current=>{
    const s=current||{checkouts:[]},prior=s.checkouts.find(c=>c.owner===owner&&c.key===key)
    if(prior){if(prior.deletedAt||prior.name!==name)throw Object.assign(Error('This creation reference was already used. Start again.'),{status:409});checkout=prior;return s}
    if(destination&&s.checkouts.some(c=>c.destinationIds.includes(destination.id)||c.pastDestinations?.some(d=>d.id===destination.id)||c.setupKeys?.some(k=>k.key===adoptionKey)))throw Object.assign(Error('This receiving option already belongs to another terminal.'),{status:409})
    if(s.checkouts.filter(c=>c.owner===owner&&!c.deletedAt).length>=20)throw Object.assign(Error('You can have up to 20 active terminals.'),{status:400})
    checkout={id:'xp_'+randomUUID(),owner,key,name,destinationIds:destination?[destination.id]:[],revisions:destination?[destination.revision]:[],legacyDestinationIds:destination?[destination.id]:[],createdAt:Date.now(),version:0};s.checkouts.push(checkout);return s
   })
   const active=await available(owner)
   return res.json({ok:true,checkout:{id:checkout!.id,name:checkout!.name,createdAt:checkout!.createdAt,version:checkout!.version||0,destinations:checkout!.destinationIds.flatMap(id=>active.filter(d=>d.id===id))}})
  }
  if(b.action==='begin-setup'){
   if(b.kind==='wallet')return res.status(409).json({ok:false,error:'Stock QR payments are no longer supported.'})
   if(b.kind==='bank')await requirePocketBasicKyc(owner)
   if(!['bank','wallet','stablecoins'].includes(b.kind))return res.status(400).json({ok:false,error:'Choose a receiving option.'})
   let key=''
   await mutateDurableJson<Store>(KEY,current=>{
    const s=current||{checkouts:[]},c=s.checkouts.find(c=>c.id===b.id&&c.owner===owner&&!c.deletedAt)
    if(!c)throw Object.assign(Error('Terminal not found.'),{status:404})
    if((c.setupKeys?.length||0)>=100)throw Object.assign(Error('Too many unfinished setups. Contact Pocket support.'),{status:409})
    key=randomUUID();c.setupKeys=[...(c.setupKeys||[]),{key,kind:b.kind}];return s
   })
   return res.json({ok:true,key})
  }
  if(b.action==='setup-usdc'){
   if(!await ownsTerminalSetupKey(owner,String(b.key||''),'stablecoins'))return res.status(409).json({ok:false,error:'Reopen USDC setup for this terminal.'})
   const networks=b.networks
   if(!Array.isArray(networks)||!networks.length||networks.length>6||new Set(networks).size!==networks.length||networks.some(n=>!['base','arbitrum','arc','ethereum','polygon','solana'].includes(n)))return res.status(400).json({ok:false,error:'Choose supported receiving networks.'})
   const terminal=(await read()).checkouts.find(c=>c.owner===owner&&!c.deletedAt&&c.setupKeys?.some(k=>k.key===b.key&&k.kind==='stablecoins'))!
   const wallets:{[network:string]:string}={}
   for(const network of networks){const link=await readCircleLink(circleLinkKey(owner,network,'payment'));if(!link||link.privyUserId!==owner||link.chain!==network||!link.circleWalletId||!(network==='solana'?isValidSolanaAddress(link.circleWalletAddress):isAddress(link.circleWalletAddress)))return res.status(409).json({ok:false,error:'Open your '+network+' wallet in Pocket before enabling it.'});wallets[network]=link.circleWalletAddress}
   const result=await createNgPosMerchant(Object.assign(Object.create(req),{headers:{...req.headers,'idempotency-key':b.key}}) as Request,{display_name:terminal.name,payout_preference:'KEEP_CRYPTO',supported_networks:networks,circle_smart_wallet_address:wallets[networks.find(n=>n!=='solana')]||'',solana_wallet_address:wallets.solana},wallets)
   if(!('merchant' in result)||!result.merchant)throw Error('Receiving setup returned no merchant.')
   const merchant=result.merchant as {merchant_id:string;supported_networks:string[];network_wallets?:{[network:string]:string}}
   if(JSON.stringify(merchant.supported_networks)!==JSON.stringify(networks)||networks.some(n=>(n==='solana'?merchant.network_wallets?.[n]!==wallets[n]:merchant.network_wallets?.[n]?.toLowerCase()!==wallets[n].toLowerCase())))return res.status(409).json({ok:false,error:'This setup was already saved with different wallets. Reopen USDC setup.'})
   return res.json({ok:true,merchant})
  }
  if(b.action==='configure'){
   const c=(await read()).checkouts.find(c=>c.id===b.id&&c.owner===owner&&!c.deletedAt)
   if(!c)return res.status(404).json({ok:false,error:'Terminal not found.'})
   if(b.version!==(c.version||0))return res.status(409).json({ok:false,error:'This terminal changed. Reopen it before saving.'})
   const destinations=await available(owner)
   const selected=Array.isArray(b.destinationIds)&&b.destinationIds.length===0?[]:validateXPayDestinations(b.destinationIds,destinations)
   if(selected.some(d=>d.kind==='xstocks'))return res.status(409).json({ok:false,error:'Stock QR payments are no longer supported.'})
   const acceptance=b.acceptance===undefined?reconcileXPayAcceptance(c.acceptance,selected):normalizeXPayAcceptance(b.acceptance,selected)
   const proofs=await Promise.all(selected.map(d=>d.kind==='xstocks'?ownedStockSetupKey(owner,d.id):ownedPosSetupKey(owner,d.id)))
   if(!await consumePocketPaymentApproval(String(req.headers['x-pocket-payment-approval']||''),owner))return res.status(403).json({ok:false,error:'Confirm with your PIN or fingerprint.'})
   let saved:Record|undefined
   await mutateDurableJson<Store>(KEY,current=>{
    const s=current||{checkouts:[]},live=s.checkouts.find(x=>x.id===c.id&&x.owner===owner&&!x.deletedAt)
    if(!live)throw Object.assign(Error('Terminal not found.'),{status:404})
    if(b.version!==(live.version||0))throw Object.assign(Error('This terminal changed. Reopen it before saving.'),{status:409})
    for(const [i,d] of selected.entries()){
     if(s.checkouts.some(other=>other.id!==live.id&&(other.destinationIds.includes(d.id)||other.pastDestinations?.some(p=>p.id===d.id))))throw Object.assign(Error('Receiving options cannot be shared between terminals.'),{status:409})
     const belongs=live.destinationIds.includes(d.id)||live.pastDestinations?.some(p=>p.id===d.id)
     if(!belongs&&!live.setupKeys?.some(k=>k.key===proofs[i]&&k.kind===(d.kind==='xstocks'?'wallet':d.kind==='stablecoins'?'stablecoins':'bank')))throw Object.assign(Error('Set up this receiving option inside this business terminal.'),{status:409})
    }
    live.pastDestinations=[...(live.pastDestinations||[]),...live.destinationIds.map((id,i)=>({id,revision:live.revisions[i]}))].filter((d,i,all)=>all.findIndex(p=>p.id===d.id&&p.revision===d.revision)===i)
    live.setupKeys=live.setupKeys?.filter(k=>!proofs.includes(k.key))
    live.destinationIds=selected.map(d=>d.id);live.revisions=selected.map(d=>d.revision);live.acceptance=acceptance;live.version=(live.version||0)+1;saved=live;return s
   })
   return res.json({ok:true,checkout:{id:saved!.id,name:saved!.name,createdAt:saved!.createdAt,version:saved!.version,acceptance:saved!.acceptance,destinations:selected}})
  }
  if(b.action==='delete'){
   const c=(await read()).checkouts.find(c=>c.id===b.id&&c.owner===owner&&!c.deletedAt)
   if(!c)return res.status(404).json({ok:false,error:'QR not found.'})
   if(!await consumePocketPaymentApproval(String(req.headers['x-pocket-payment-approval']||''),owner))return res.status(403).json({ok:false,error:'Confirm with your PIN or fingerprint.'})
   await mutateDurableJson<Store>(KEY,current=>({checkouts:(current?.checkouts||[]).map(x=>x.id===c.id&&x.owner===owner?{...x,deletedAt:Date.now()}:x)}))
   return res.json({ok:true})
  }
  return res.status(400).json({ok:false,error:'Unsupported XPay action.'})
 }catch(e){const error=e as Error&{status?:number;code?:string};return res.status(error.status||503).json({ok:false,code:error.code?.startsWith('KYC_')?error.code:undefined,error:error.status&&error.status<500?error.message:'XPay is temporarily unavailable.'})}
}
