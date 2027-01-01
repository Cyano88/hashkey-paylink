import {recipientClaims} from './base-recipient-claims.js'
import type {BaseGiftConfig} from './base-stock-service.js'
import {startBaseStockGifts} from './base-stock-service.js'
import {baseStocks} from '../base-stock-assets.js'
import {planBaseStockGift} from './base-stock-funding.js'
import {GiftError} from './types.js'
import {Interface} from 'ethers'
import {formatUnits,parseUnits} from 'viem'

type DB=Parameters<typeof startBaseStockGifts>[0]
type Draft={message?:string;symbol:string;recipient:string;shares:string;unlockAt:string}
type Approval=NonNullable<Awaited<ReturnType<BaseGiftConfig['approved']>>>
export type BaseGiftProvider=BaseGiftConfig & {
 claimWallet?:(owner:string)=>Promise<{address:string;id:string}>
 // Resolve the Pocket ID to a Base payment wallet and persist the immutable review.
 prepare:(owner:string,draft:Draft)=>Promise<Approval & {recipientId:string;state?:Awaited<ReturnType<BaseGiftConfig['snapshot']>>}>
}
type Security=(token:string,owner:string)=>Promise<boolean>
let mobile:Awaited<ReturnType<typeof initialize>>|undefined
export function scheduledStockGifts(){return mobile}

async function initialize(db:DB,config:BaseGiftProvider,consume:Security,issue?:Parameters<typeof startBaseStockGifts>[2],circle?:Parameters<typeof recipientClaims>[3]){
 if(typeof config.prepare!=='function'||typeof consume!=='function')throw Error('Missing gift approval provider')
 const claims=config.recipientOnly&&config.claimWallet?await recipientClaims(db,config,consume,circle):undefined
 const service=await startBaseStockGifts(db,config,issue)
 async function review(owner:string,draft:Draft){
  const {symbol,shares,recipient,unlockAt,message}=draft
  if(message!==undefined&&(typeof message!=='string'||!message||message!==message.trim()||message.length>160||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(message)))throw new GiftError(400,'Check your gift message.')
  const asset=Object.prototype.hasOwnProperty.call(baseStocks,symbol)?baseStocks[symbol]:undefined
  const now=Math.floor(Date.now()/1000)
  if(!owner||!asset||!/^\d{1,18}(?:\.\d{1,8})?$/.test(shares)||(unlockAt!=='instant'&&(!/^\d{10}$/.test(unlockAt)||
     Number(unlockAt)<=now+300))||!recipient||recipient.length>64)throw Error('Invalid gift')
  const units=parseUnits(shares,8)
  if(units<=0n)throw Error('Invalid amount')
  const saved=await config.prepare(owner,{message,symbol,shares,recipient,unlockAt})
  const g=saved.intent
  if(g.ownerId!==owner||g.asset.toLowerCase()!==asset.address.toLowerCase()||g.units<=0n||
     saved.recipientId!==recipient||g.message!==message||!!g.instant!==(unlockAt==='instant')||g.unlockAt!==(unlockAt==='instant'?0:Number(unlockAt))||!Number.isSafeInteger(saved.expiresAt)||
     g.deadline!==saved.expiresAt||saved.expiresAt<=Date.now()/1000)throw Error('Gift changed')
  const snapshot=saved.state??await config.snapshot(g)
  const plan=planBaseStockGift(g,config.deployment,snapshot)
  if(snapshot.chainId!==8453||plan.callData!==saved.plan.callData||plan.id!==saved.plan.id||
    plan.total!==saved.plan.total||plan.fee!==saved.plan.fee)throw Error('Review changed')
  const shareUnits=g.units*g.multiplier/10n**18n
  if(shareUnits<=0n||shareUnits>units||(g.units+1n)*g.multiplier/10n**18n<units)throw Error('Gift is below one display unit')
  await service.stage(saved)
  return {id:g.attemptId,message,symbol,amount:formatUnits(g.units,asset.decimals),multiplier:String(g.multiplier),recipient,address:g.recipient,unlockAt,expiresAt:saved.expiresAt,
   shares:formatUnits(shareUnits,8),fee:formatUnits(plan.fee,asset.decimals),total:formatUnits(plan.total,asset.decimals)}
 }
 async function authorize(owner:string,id:string,userToken:string,approval:string){
  if(!await consume(approval,owner))throw new GiftError(403,'Confirm with your Pocket PIN or biometrics.')
  return service.authorize(owner,id,userToken)
 }
 async function status(owner:string,id:string){
  if(!owner||!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid gift')
  const row=await db.query(`SELECT f.state,r.state AS delivery,r.delivery_hash FROM pocket_base_stock_funding f
   LEFT JOIN pocket_base_stock_releases r ON r.escrow=f.escrow AND r.id=f.gift
    AND r.funding_hash=f.tx AND r.recipient=lower(f.review::jsonb->>'recipient')
    AND r.asset=lower(f.review::jsonb->>'asset') AND r.units=(f.review::jsonb->>'units')
    AND r.unlock_at::text=(f.review::jsonb->>'unlockAt')
   WHERE f.attempt=$1 AND f.review::jsonb->>'ownerId'=$2 AND f.escrow=$3`,[id,owner,config.deployment.escrow.toLowerCase()])
  const found=row.rows[0]
  if(!found)return 'unknown'
  if(found.state==='reviewed')return 'unclaimed'
  if(found.state==='not_submitted')return 'not_submitted'
  if(['cancelled','reverted'].includes(found.state))return 'cancelled'
  if(found.state==='review')return 'review'
  if(found.state!=='queued')return 'pending'
  if(found.delivery==='released'&&/^0x[0-9a-f]{64}$/i.test(found.delivery_hash)&&BigInt(found.delivery_hash)!==0n)return 'delivered'
  if(['waiting','checking'].includes(found.delivery))return 'scheduled'
  return 'review'
 }
 async function recover(owner:string,id:string){
  if(!owner||!/^[a-f0-9-]{36}$/i.test(id))throw Error('Invalid gift')
  // A late request must lose the same database claim before the app can offer another gift.
  const retired=await db.query(`UPDATE pocket_base_stock_funding SET state='not_submitted',due=null
   WHERE attempt=$1 AND review::jsonb->>'ownerId'=$2 AND escrow=$3 AND state='reviewed'
    AND tx IS NULL AND challenge IS NULL RETURNING attempt`,[id,owner,config.deployment.escrow.toLowerCase()])
  return retired.rows.length?'not_submitted':status(owner,id)
 }
 // A release already pays the recipient. Opening it is an idempotent receipt
 // acknowledgement, never a second transfer or a new signing challenge.
 async function inbox(owner:string,openId?:string){
  if(!owner||openId!==undefined&&!/^[a-f0-9-]{36}$/i.test(openId))throw new GiftError(400,'Choose a gift.')
  const escrow=config.deployment.escrow.toLowerCase()
  const rows=await db.query(`SELECT f.attempt,f.review,f.revealed_shares,r.state,r.delivery_hash FROM pocket_base_stock_funding f
   JOIN pocket_base_stock_releases r ON r.escrow=f.escrow AND r.id=f.gift AND r.funding_hash=f.tx
    AND r.recipient=lower(f.review::jsonb->>'recipient') AND r.asset=lower(f.review::jsonb->>'asset')
    AND r.units=(f.review::jsonb->>'units') AND r.unlock_at::text=(f.review::jsonb->>'unlockAt')
   WHERE f.state='queued' AND f.escrow=$1 AND f.review::jsonb->>'beneficiary'=$2
    AND ($3::text IS NULL OR f.attempt=$3)
   ORDER BY f.revealed_shares IS NULL DESC,r.unlock_at DESC,f.attempt`,[escrow,owner,openId??null])
  if(openId&&!rows.rows.length)throw new GiftError(404,'Gift unavailable.')
  const gifts=[]
  for(const row of rows.rows){
   const g=JSON.parse(row.review)
   const id=row.attempt,unlockAt=Number(g.unlockAt)
   let delivered=row.state==='released'&&/^0x[0-9a-f]{64}$/i.test(row.delivery_hash)&&BigInt(row.delivery_hash)!==0n
   if(!delivered&&claims&&row.state==='waiting'&&unlockAt<=Date.now()/1000){
    const state=await claims.inspect(g.id,g.recipient,g.asset,BigInt(g.units),unlockAt).catch(()=>'checking')
    if(state==='delivered'){
     const result=await db.query('SELECT delivery_hash FROM pocket_base_stock_releases WHERE escrow=$1 AND id=$2 AND state=\'released\'',[escrow,g.id])
     row.delivery_hash=result.rows[0]?.delivery_hash;delivered=!!row.delivery_hash
    }else if(!openId){gifts.push({id,unlockAt,state});continue}
   }
   if(!delivered){
    if(openId)throw new GiftError(409,'Gift not delivered yet.')
    gifts.push({id,unlockAt,state:unlockAt>Date.now()/1000?'locked':'checking'})
    continue
   }
   let shares=row.revealed_shares
   if(!shares&&!openId){
    gifts.push({id,unlockAt,state:'ready',delivered:true})
    continue
   }
   const symbol=Object.keys(baseStocks).find(k=>baseStocks[k].address.toLowerCase()===g.asset.toLowerCase())
   if(!symbol)throw Error('Unknown gift asset')
   if(!shares){
    const provider=config.provider
    const receipt=await provider.getTransactionReceipt(row.delivery_hash)
    if(!receipt||receipt.status!==1||receipt.hash.toLowerCase()!==row.delivery_hash.toLowerCase()||
       (await provider.getNetwork()).chainId!==8453n)throw Error('Delivery unavailable')
    const abi=new Interface(['function uiMultiplier() view returns(uint256)'])
    const data=await provider.call({to:g.asset,data:abi.encodeFunctionData('uiMultiplier'),blockTag:receipt.blockNumber})
    const [ratio]=abi.decodeFunctionResult('uiMultiplier',data)
    const units=BigInt(g.units)*BigInt(ratio)/10n**18n
    if(units<=0n)throw Error('Invalid delivered quantity')
    const saved=await db.query(`UPDATE pocket_base_stock_funding SET notice_after=CASE WHEN revealed_shares IS NULL THEN 0 ELSE notice_after END,notice_failures=CASE WHEN revealed_shares IS NULL THEN 0 ELSE notice_failures END,revealed_shares=COALESCE(revealed_shares,$1)
     WHERE attempt=$2 AND escrow=$3 AND review=$4 AND state='queued' RETURNING revealed_shares`,
     [formatUnits(units,8),id,escrow,row.review])
    shares=saved.rows[0]?.revealed_shares
    if(!shares)throw Error('Gift changed')
   }
   gifts.push({id,unlockAt,state:'claimed',symbol,shares,quantity:formatUnits(BigInt(g.units),8),message:g.message})
  }
  return gifts
 }
 return {review,authorize,status,recover,inbox,claim:claims?.claim,escrow:config.deployment.escrow}
}
export async function bootBaseStockGifts(db:DB,provider:BaseGiftProvider,consume:Security,issue?:Parameters<typeof startBaseStockGifts>[2],circle?:Parameters<typeof recipientClaims>[3]){
 mobile=await initialize(db,provider,consume,issue,circle)
 return mobile
}
