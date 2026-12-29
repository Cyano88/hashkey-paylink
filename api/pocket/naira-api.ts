import {nairaOwner} from './naira-access.js'
import type {Request,Response} from 'express'
import {randomUUID} from 'node:crypto'
import {verifyBankUser} from './bank-auth.js'
import {bankEnabled} from './naira-identity.js'
import {requirePocketBasicKyc} from './kyc-level.js'
import {storedNairaPayer} from './kyc-v3.js'
import {activeNaira,createPersonalOrder} from './naira-orders.js'
import {bankGatewayRuntime,nairaFundingWallet} from './gateway-review.js'
import {listPaycrestInstitutions,getPaycrestOnrampRate,isPaycrestConfigured} from '../paycrest-pos.js'

export async function personalNairaApi(req:Request,res:Response){
 res.setHeader('Cache-Control','private, no-store')
 const fail=(code:string,status=503)=>res.status(status).json({code})
 if(!bankEnabled()||!isPaycrestConfigured())return fail('disabled',404)
 try{
  const {userId:owner}=await verifyBankUser(req)
  if(!nairaOwner(owner))return fail('disabled',404)
  const {action,account,bank,amount}=req.body||{}
  if(action==='available'){
   const identity=await requirePocketBasicKyc(owner)
   if(identity.country!=='NG'||!identity.reference)return res.json({available:false})
   try{await storedNairaPayer(owner,identity.reference)}catch{return res.json({available:false})}
   return res.json({available:true})
  }
  const client=bankGatewayRuntime().clients.base
  if(!client)return fail('unavailable')
  const active=await activeNaira(owner,client)
  if(!['idle','completed','unpaid','refunded'].includes(active.state)||action==='status')return res.json(active)
  const identity=await requirePocketBasicKyc(owner)
  if(identity.country!=='NG'||!identity.reference)return fail('identity',403)
  try{await storedNairaPayer(owner,identity.reference)}catch{return fail('identity',403)}
  if(action!=='open'&&action!=='create')return fail('invalid',400)
  const banks=await listPaycrestInstitutions('NGN')
  if(action==='open')return res.json({state:'entry',banks:banks.map(({code,name})=>({code,name}))})
  if(typeof account!=='string'||!/^\d{10}$/.test(account)||!banks.some(b=>b.code===bank)||
    typeof amount!=='string'||!/^([1-9]\d{0,8})(\.\d{1,2})?$/.test(amount))return fail('invalid',400)
  const [wallet,rate]=await Promise.all([nairaFundingWallet(owner),getPaycrestOnrampRate()])
  if(!wallet)return fail('wallet',409)
  if(Number(amount)<rate)return fail('minimum',400)
  const order=await createPersonalOrder({owner,wallet,rate:rate.toFixed(8),amountNgn:amount,
   reference:'pcng-'+randomUUID().replaceAll('-','')},{institution:bank,accountIdentifier:account})
  const {holder,account:destination,bank:institution,payerAmount,expiresAt,usdc}=order
  return res.json({state:'awaiting',details:{holder,account:destination,bank:institution,payerAmount,expiresAt,usdc}})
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
