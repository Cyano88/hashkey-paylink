import {randomUUID} from 'node:crypto'
import {parseUnits,isAddress,zeroAddress,type Address} from 'viem'
import {queryDurablePostgres as query} from '../render-durable-store.js'
import {readCircleLink,circleLinkKey} from '../privy-circle-link.js'
import {sendPocketPush} from './push-devices.js'
import {quoteNaira,submitNaira,resolveNairaTx,verifyNairaCredit,verifyFundingWallet,settlement,type Route,type Batch} from './naira-circle.js'

const table='pocket_personal_ngn_orders'
export async function nairaRoute(owner:string){
 const link=await readCircleLink(circleLinkKey(owner,'arc','payment'))
 if(link?.privyUserId!==owner||link.chain!=='arc'||link.purpose!=='payment'||link.circleBlockchain!=='ARC'||
  !link.circleWalletId||!isAddress(link.circleWalletAddress)||link.circleWalletAddress===zeroAddress)throw Error('No linked account')
 return {arc:link.circleWalletAddress.toLowerCase() as Address,arcId:link.circleWalletId}
}
export async function newRoute(owner:string){
 const [route]=await Promise.all([nairaRoute(owner),verifyFundingWallet()])
 const cap=process.env.POCKET_NAIRA_SPONSOR_MAX_MICRO_USDC
 if(!cap||!/^\d+$/.test(cap)||BigInt(cap)<=0n)throw Error('No fee limit')
 const {rows}=await query('SELECT 1 FROM pocket_ngn_sponsor WHERE id=1 AND remaining >= $1',[cap])
 if(!rows.length)throw Error('No sponsor reserve')
 return {wallet:settlement,route}
}
const deps={quoteNaira,submitNaira,resolveNairaTx,verifyNairaCredit,nairaRoute,sendPocketPush}
export async function settle(reference:string,d=deps){
 const {rows:[r]}=await query(`UPDATE ${table} SET next_check=now()+interval '30 seconds'
  WHERE reference=$1 AND state='ready_for_review' AND proof IS NOT NULL AND intent ? 'route'
  AND (next_check IS NULL OR next_check<=now()) RETURNING *`,[reference])
 if(!r)return
 const route:Route=r.intent.route
 const credit=parseUnits(r.delivery.amount,6).toString()
 let batch:Batch=r.batch
 let id:string|undefined=r.circle_id
 try{
  if(!batch){
   if(process.env.POCKET_NAIRA_AUTO!=='true'||r.intent.wallet!==settlement)return
   const [current,plan]=await Promise.all([d.nairaRoute(r.owner),d.quoteNaira(route,credit)])
   if(route.arc!==current.arc||route.arcId!==current.arcId||plan.arc!==route.arc||plan.arcId!==route.arcId)throw Error('Owner mismatch')
   batch={reference,key:randomUUID(),plan,credit}
   // Reserve only pre-funded sponsor funds. A single conditional write owns submission.
   const claimed=await query(`WITH reserved AS (
    UPDATE pocket_ngn_sponsor SET remaining=remaining-$2::bigint WHERE id=1 AND remaining>=$2::bigint
    AND EXISTS(SELECT 1 FROM ${table} WHERE reference=$1 AND batch IS NULL AND state='ready_for_review' FOR UPDATE)
    RETURNING id)
    UPDATE ${table} SET batch=$3 WHERE reference=$1 AND batch IS NULL AND EXISTS(SELECT 1 FROM reserved) RETURNING reference`,
    [reference,plan.providerFee,batch])
   if(!claimed.rows.length)return
   id=await d.submitNaira(batch)
   await query(`UPDATE ${table} SET circle_id=$2 WHERE reference=$1`,[reference,id])
  }
  if(batch.credit!==credit||batch.reference!==reference||batch.plan.arc!==route.arc||batch.plan.arcId!==route.arcId)throw Error('Mismatched batch')
  // A timeout can mean the provider accepted it. Recover by refId, never re-sign blindly.
  const hash=await d.resolveNairaTx(reference,id)
  if(!hash)return
  const dest=await d.verifyNairaCredit(batch,hash)
  if(!dest)return
  const result=await query(`UPDATE ${table} SET state='completed',base_hash=$2,arc_hash=$3,updated_at=now(),next_check=null
   WHERE reference=$1 AND state='ready_for_review' AND batch->>'key'=$4 RETURNING reference`,[reference,hash,dest,batch.key])
  if(result.rows.length)void notify(reference,d).catch(()=>{})
 }finally{
  const retry=await query(`UPDATE ${table} SET next_check=now()+CASE WHEN paid_at>now()-interval '2 minutes' THEN interval '3 seconds'
   WHEN paid_at>now()-interval '1 hour' THEN interval '30 seconds' ELSE interval '10 minutes' END
   WHERE reference=$1 AND state='ready_for_review' RETURNING paid_at,batch`,[reference])
  const row=retry.rows[0]
  if(row?.batch&&Date.now()-new Date(row.paid_at).getTime()<120000&&process.env.NODE_ENV==='production'){
   // Only schedule while a submitted order is fresh. The database lease
   // deduplicates this wakeup against interactive checks and recovery.
   setTimeout(()=>void settle(reference).catch(()=>{}),3200).unref()
  }
 }
}
export async function notify(reference:string,d=deps){
 const {rows:[r]}=await query(`UPDATE ${table} SET next_check=now()+interval '1 minute'
  WHERE reference=$1 AND intent ? 'route' AND state IN ('completed','refunded','unpaid') AND paid_at IS NOT NULL
  AND notified IS FALSE AND updated_at>now()-interval '24 hours' AND (next_check IS NULL OR next_check<=now()) RETURNING *`,[reference])
 if(!r)return
 const title=r.state==='completed'?'Cash added':r.state==='refunded'?'Deposit refunded':'Deposit failed'
 const body=r.state==='completed'?'Your deposit is available in Pocket Cash.':r.state==='refunded'?'Your deposit was returned.':'No cash was added.'
 const tag='naira:'+reference
 if(await d.sendPocketPush(r.owner,tag+':final',{title,body,tag,path:'/activity?receipt='+encodeURIComponent(tag),occurredAt:new Date(r.updated_at).getTime()}))
  await query(`UPDATE ${table} SET notified=true WHERE reference=$1`,[reference])
}
export async function recoverNaira(){
 const {rows}=await query(`SELECT reference,state FROM ${table} WHERE intent ? 'route' AND paid_at IS NOT NULL
  AND (next_check IS NULL OR next_check<=now()) AND (state='ready_for_review' OR
  (state IN ('completed','refunded','unpaid') AND NOT notified AND updated_at>now()-interval '24 hours'))
  ORDER BY next_check NULLS FIRST LIMIT 5`)
 await Promise.allSettled(rows.map(r=>r.state==='ready_for_review'?settle(r.reference):notify(r.reference)))
}
