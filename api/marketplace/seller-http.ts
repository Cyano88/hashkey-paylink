import {sellerWithdrawal,sellerPayoutRoute} from './seller-withdrawal.js'
import {subaccounts} from './subaccounts.js'
import {earningsByAsset,earningsHistory,sellerScopes} from './earnings.js'
import type {SellerIdentityStore} from './seller-identity.js'
import {marketplaceReceiptNames} from './receipt-branding.js'
import {sellerBankPresentation} from './seller-bank-presentation.js'
import {readDurableJson} from '../render-durable-store.js'
import type {MarketplaceStore} from './repository.js'
import {Router} from 'express'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {listPaycrestInstitutions} from '../paycrest-pos.js'
import {marketplaceSellerIdentity,marketplaceBankVerifier} from './seller-runtime.js'
import {createMarketplaceRepository} from './repository.js'
import {marketplaceFields} from './application.js'
export function createMarketplaceSellerRouter(){
 const router=Router()
 const projects=[...new Set((process.env.MARKETPLACE_PROJECT_IDS??'').split(',').map(id=>id.trim()).filter(Boolean))]
 console.info('[seller-payouts] configured routes',JSON.stringify({
  bank:projects.filter(id=>sellerPayoutRoute(id,'cash_balance')).length,
  wallet:projects.filter(id=>sellerPayoutRoute(id,'wallet_usdc')).length,
  instructions:process.env.MARKETPLACE_INSTRUCTIONS_ENABLED==='true',
  bankQuotes:process.env.MARKETPLACE_BANK_PAYOUTS_ENABLED==='true',
  bankWorker:process.env.MARKETPLACE_BANK_WORKER_ENABLED==='true',
  walletWorker:process.env.MARKETPLACE_WALLET_WORKER_ENABLED==='true'
 }))
 const bankDetails=(scope:{projectId:string;sellerId:string})=>sellerBankPresentation(scope,{read:()=>readDurableJson<MarketplaceStore>('hashpaylink:marketplace-accounting-foundation:v1'),decrypt:b=>marketplaceBankVerifier().decrypt(b),institutions:()=>listPaycrestInstitutions('NGN')})
 const authenticate=async(req:Parameters<typeof verifiedPrivyUser>[0],res:import('express').Response)=>{
  try{return await verifiedPrivyUser(req)}
  catch(e){const status=(e as {status?:number})?.status
   res.sendStatus(status===401||status===403?status:503)
   return null
  }
 }
 const links=async()=>(await readDurableJson<SellerIdentityStore>('hashpaylink:marketplace-seller-identities:v1'))?.links??[]
 const ledger=()=>readDurableJson<MarketplaceStore>('hashpaylink:marketplace-accounting-foundation:v1')
 router.post('/withdrawals',async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store')
  const user=await authenticate(req,res)
  if(!user)return
  try{
   const data=await sellerWithdrawal(user.userId,req.body,req.get('x-pocket-payment-approval')||'')
   return res.json({ok:true,data})
  }catch(e){
   const code=(e as {code?:string})?.code
   if(code==='MARKETPLACE_WITHDRAWAL_BELOW_MINIMUM')return res.status(400).json({ok:false,error:'minimum'})
   if(e instanceof Error&&['approval','expired','destination','unavailable','balance','busy','unknown'].includes(e.message))return res.status(409).json({ok:false,error:e.message})
   return res.status(503).json({ok:false,error:'unavailable'})
  }
 })
 router.get('/earnings',async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store')
  if(process.env.MARKETPLACE_INSTRUCTIONS_ENABLED!=='true')return res.sendStatus(503)
  if(Object.keys(req.query).some(k=>k!=='earningsHistory'||req.query[k]!=='1'))return res.sendStatus(400)
  const user=await authenticate(req,res)
  if(!user)return
  try{
   const scopes=async()=>sellerScopes(user.userId,await links())
   const identity=await readDurableJson<SellerIdentityStore>('hashpaylink:marketplace-seller-identities:v1')
   const accounts=sellerScopes(user.userId,identity?.links??[])
   if(!accounts.length)return res.json({ok:true,accounts:[]})
   const [store,names]=await Promise.all([ledger(),marketplaceReceiptNames()])
   if(!store)throw Error('Missing accounting store.')
   const result=accounts.map(({projectId,sellerId})=>({
    payoutRoute:sellerPayoutRoute(projectId,identity?.subaccounts?.find(a=>a.projectId===projectId&&a.sellerId===sellerId&&!a.closed)?.settlement),
    projectId,sellerId,name:Object.hasOwn(names,projectId)?names[projectId]:'Marketplace',
    ...(req.query.earningsHistory==='1'?{earningEntries:earningsHistory(store.books,projectId,{role:'seller',sellerId})}:{}),
    balances:earningsByAsset(store.books,projectId,{role:'seller',sellerId})
   }))
   if(JSON.stringify(accounts)!==JSON.stringify(await scopes()))return res.sendStatus(403)
   return res.json({ok:true,accounts:result})
  }catch{return res.status(503).json({ok:false,error:'Earnings are temporarily unavailable.'})}
 })
 router.post('/subaccounts',async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store')
  if(process.env.MARKETPLACE_INSTRUCTIONS_ENABLED!=='true')return res.sendStatus(503)
  const user=await authenticate(req,res)
  if(!user)return
  try{return res.json({ok:true,data:await subaccounts.mobile(user,req.body)})}
  catch(e){
   const status=e instanceof Error&&e.message==='Marketplace authorization denied.'?403:e instanceof Error&&e.message.startsWith('Invalid ')?400:e instanceof Error&&e.message==='Subaccount already exists.'?409:503
   return res.status(status).json({ok:false})
  }
 })
 router.post('/session',async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer')
  if(process.env.MARKETPLACE_INSTRUCTIONS_ENABLED!=='true')return res.status(503).json({ok:false,error:'Marketplace seller verification is not active.'})
  try{
   const user=await verifiedPrivyUser(req),token=String(req.headers['x-seller-session']??''),identity=marketplaceSellerIdentity(),action=req.body?.action
   if(action==='inspect'||action==='connect'){const v=marketplaceFields(req.body,action==='connect'?['action','consent']:['action']);const data=action==='connect'?await identity.connect(token,user.userId,v.consent===true):await identity.inspect(token,user.userId);const bankAccounts=data.connected?await bankDetails(await identity.scope(token,user.userId)):[];return res.json({ok:true,data:{...data,bankAccounts}})}
   const scope=await identity.scope(token,user.userId)
   if(action==='reporting'){const v=marketplaceFields(req.body,['action','reporting']);const data=await identity.reporting(token,user.userId,v.reporting);return res.json({ok:true,data:{...data,bankAccounts:await bankDetails(scope)}})}
   if(action==='banks'){marketplaceFields(req.body,['action']);return res.json({ok:true,data:await listPaycrestInstitutions('NGN')})}
   if(action==='bank'){
    const v=marketplaceFields(req.body,['action','beneficiaryId','bankCode','accountNumber'])
    if([v.beneficiaryId,v.bankCode,v.accountNumber].some(x=>typeof x!=='string'))throw Error('Invalid bank account details.')
    const verifier=marketplaceBankVerifier(),repository=createMarketplaceRepository({verifyBank:verifier.verify})
    const b=await repository.registerBank({...scope,beneficiaryId:v.beneficiaryId as string,bankCode:v.bankCode as string,accountNumber:v.accountNumber as string})
    const details=(await bankDetails(scope)).find(item=>item.beneficiaryId===b.beneficiaryId);if(!details)throw Error('Verified bank details unavailable.');return res.json({ok:true,data:details})
   }
   return res.status(400).json({ok:false,error:'Invalid seller action.'})
  }catch(error){const message=error instanceof Error?error.message:'';const safe=/^(Seller verification link has expired|Seller session|This seller|Consent is required|Seller identity replacement|Connect |Complete Nigerian Basic|Bank account name does not match|Use a resolved institution|Invalid bank account|Marketplace bank setup|Beneficiary version|Provide valid business summary|Choose daily or weekly business|Choose a valid summary timezone)/.test(message);return res.status(safe?400:503).json({ok:false,error:safe?message:'Seller setup could not be completed. Sign in again or retry shortly.'})}
 })
 return router
}
