import {queryDurablePostgres as query} from '../render-durable-store.js'
import {bindNairaPayer,matchRefundName} from './naira-funding.js'
import {sealRefundBank,openRefundBank} from './naira-identity.js'
import {verifyPaycrestAccount} from '../paycrest-pos.js'
import {nairaOwner} from './naira-access.js'
import type {Request,Response} from 'express'
import {randomUUID} from 'node:crypto'
import {verifyBankUser} from './bank-auth.js'
import {bankEnabled} from './naira-identity.js'
import {requirePocketBasicKyc} from './kyc-level.js'
import {storedNairaPayer} from './kyc-v3.js'
import {followOrder,nairaReceipts,activeNaira,createPersonalOrder} from './naira-orders.js'
import {bankGatewayRuntime,nairaFundingWallet} from './gateway-review.js'
import {listPaycrestInstitutions,getPaycrestOnrampRate,isPaycrestConfigured} from '../paycrest-pos.js'

export async function personalNairaApi(req:Request,res:Response){
 res.setHeader('Cache-Control','private, no-store')
 const fail=(code:string,status=503)=>res.status(status).json({code})
 if(!bankEnabled()||!isPaycrestConfigured())return fail('disabled',404)
 try{
  const {userId:owner}=await verifyBankUser(req)
  if(!nairaOwner(owner))return fail('disabled',404)
  const {action,amount}=req.body||{}
  let {account,bank}=req.body||{}
  if(action==='available'){
   const identity=await requirePocketBasicKyc(owner)
   if(identity.country!=='NG'||!identity.reference)return res.json({available:false})
   try{await storedNairaPayer(owner,identity.reference)}catch{return res.json({available:false})}
   return res.json({available:true})
  }
  const reference=req.body?.reference
  if(action==='follow'){
   if(typeof reference!=='string'||!/^pcng-[0-9a-f]{32}$/.test(reference))return fail('invalid',400)
   return res.json(await followOrder(owner,reference))
  }
  const client=bankGatewayRuntime().clients.base
  if(!client)return fail('unavailable')
  const active=await activeNaira(owner,client,action==='status')
  if(action==='status'&&typeof reference==='string'&&/^pcng-[0-9a-f]{32}$/.test(reference)&&!('reference' in active&&active.reference===reference)){
   const [receipt]=await nairaReceipts(owner,reference)
   if(receipt)return res.json(receipt)
  }
  if(!['idle','completed','unpaid','refunded'].includes(active.state)||action==='status')return res.json(active)
  const identity=await requirePocketBasicKyc(owner)
  if(identity.country!=='NG'||!identity.reference)return fail('identity',403)
  let payer
  try{payer=bindNairaPayer(owner,identity,await storedNairaPayer(owner,identity.reference))}catch{return fail('identity',403)}
  if(!['open','create','lookup','link'].includes(action))return fail('invalid',400)
  const {rows:[record]}=await query('SELECT protected FROM pocket_ngn_refund_bank WHERE owner=$1 AND verification=$2',[owner,identity.reference])
  const linked=record?openRefundBank(owner,identity.reference,record.protected):null
  const modern=req.body?.setupVersion===1
  if(action==='open'&&modern&&linked)return res.json({state:'entry',linked:true,banks:[],rate:await getPaycrestOnrampRate().catch(()=>undefined)})
  const banks=await listPaycrestInstitutions('NGN')
  if(action==='open')return res.json({state:'entry',linked:false,banks:banks.map(({code,name})=>({code,name}))})
  if(action==='create'&&linked){bank=linked.bank;account=linked.account}
  if(typeof account!=='string'||!/^\d{10}$/.test(account)||!banks.some(b=>b.code===bank))return fail('invalid',400)
  if(action==='lookup'||action==='link'){
   if(linked)return fail('linked',409)
   const accountName=await verifyPaycrestAccount({institution:bank,accountIdentifier:account})
   matchRefundName(accountName,payer.fullName)
   if(action==='lookup')return res.json({state:'verified',accountName})
   const box=sealRefundBank(owner,identity.reference,bank,account)
   const saved=await query(`INSERT INTO pocket_ngn_refund_bank(owner,verification,protected) VALUES($1,$2,$3)
     ON CONFLICT(owner) DO UPDATE SET verification=excluded.verification,protected=excluded.protected
     WHERE pocket_ngn_refund_bank.verification<>excluded.verification RETURNING owner`,[owner,identity.reference,box])
   if(!saved.rowCount)return fail('linked',409)
   return res.json({state:'linked'})
  }
  if((modern||process.env.POCKET_NAIRA_AUTO==='true')&&!linked)return fail('setup',409)
  if(typeof amount!=='string'||!/^([1-9]\d{0,8})(\.\d{1,2})?$/.test(amount))return fail('invalid',400)
  const auto=process.env.POCKET_NAIRA_AUTO==='true'
  const [target,rate]=await Promise.all([auto?import('./naira-settlement.js').then(m=>m.newRoute(owner)):
    nairaFundingWallet(owner).then(wallet=>({wallet,route:undefined})),getPaycrestOnrampRate()])
  const {wallet,route}=target
  if(!wallet)return fail('wallet',409)
  if(Number(amount)<rate)return fail('minimum',400)
  const newRef='pcng-'+randomUUID().replaceAll('-','')
  const order=await createPersonalOrder({owner,wallet,route,rate:rate.toFixed(8),amountNgn:amount,
   reference:newRef},{institution:bank,accountIdentifier:account})
  const {holder,account:destination,bank:institution,payerAmount,expiresAt,usdc}=order
  return res.json({state:'awaiting',...(route?{reference:newRef}:{}),details:{requested:amount,holder,account:destination,bank:institution,payerAmount,expiresAt,usdc}})
 }catch(e){
  const error=e as {status?:number;code?:string}
  if(error.status===401)return fail('auth',401)
  if(error.code==='KYC_BASIC_REQUIRED')return fail('identity',403)
  if(error.code==='BANK_ACCOUNT_MISMATCH')return fail('name',400)
  if(error.code==='BANK_ACCOUNT_INVALID')return fail('bank',400)
  if(error.code==='NGN_DECLINED')return fail('declined',422)
  return fail('unavailable')
 }
}
