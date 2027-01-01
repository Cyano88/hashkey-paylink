import type {PoolClient} from 'pg'
import {isPocketId} from '../../../src/pocket/lib/pocketId.js'

type Db=Pick<PoolClient,'query'>
type Push=typeof import('../push-devices.js').sendPocketPush
const table='pocket_base_stock_funding'

// Historical gifts start retired. Only newly verified funding enters this queue.
// 0 awaits receipt, 1 awaits delivery, 2 awaits opening, 3 is complete.
export async function installStockGiftNotices(db:Db){
 await db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS notice_step integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS notice_after bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notice_failures integer NOT NULL DEFAULT 0`)
 await db.query(`CREATE INDEX IF NOT EXISTS base_gift_notice_due ON ${table}(escrow,notice_after)
  WHERE state='queued' AND notice_step<3`)
}

// Invoked under the gift notice advisory lock. Push delivery also deduplicates
// the stable event ID if the worker stops after sending but before saving.
export async function drainStockGiftNotices(db:Db,escrow:string,send:Push,now=Math.floor(Date.now()/1000)){
 const rows=await db.query(`SELECT f.attempt,f.review,f.notice_step,f.notice_failures,f.revealed_shares,
  r.unlock_at,r.state AS delivery,r.delivery_hash
  FROM ${table} f JOIN pocket_base_stock_releases r ON r.escrow=f.escrow AND r.id=f.gift
   AND r.funding_hash=f.tx AND r.recipient=lower(f.review::jsonb->>'recipient')
   AND r.asset=lower(f.review::jsonb->>'asset') AND r.units=f.review::jsonb->>'units'
   AND r.unlock_at::text=f.review::jsonb->>'unlockAt'
  WHERE f.escrow=$1 AND f.state='queued' AND f.notice_step<3 AND f.notice_after<=$2
   AND f.review::jsonb->>'beneficiary' IS NOT NULL
   AND ((f.notice_step=0 AND r.state='waiting' AND r.unlock_at>$2) OR
    (r.state='released' AND (f.notice_step<2 OR f.revealed_shares IS NOT NULL)))
  ORDER BY f.notice_after,f.attempt LIMIT 20`,[escrow.toLowerCase(),now])
 for(const row of rows.rows){
  const gift=JSON.parse(row.review)
  const delivered=row.delivery==='released'&&/^0x[0-9a-f]{64}$/i.test(row.delivery_hash)&&BigInt(row.delivery_hash)!==0n
  if(!gift.ownerId||!gift.beneficiary||gift.ownerId===gift.beneficiary||(!delivered&&row.delivery==='released'))continue
  const opened=delivered&&!!row.revealed_shares
  const kind=opened?'opened':delivered&&row.notice_step===1?'unlocked':'received'
  const recipient=isPocketId(gift.recipientId)?'@'+gift.recipientId:'Your recipient'
  const text=opened?{title:'Your gift was opened',body:recipient+' opened your stock gift.'}
   :kind==='unlocked'?{title:'Gift unlocked',body:'Your stock gift is ready to unwrap.'}
   :{title:'Gift received',body:delivered?'Your stock gift is ready to unwrap.':'You have a stock gift waiting in Pocket.'}
  let ok=false
  try{
   ok=await send(opened?gift.ownerId:gift.beneficiary,'base-stock-gift:'+row.attempt+':'+kind,
    {...text,path:'/xstocks/portfolio'})
  }catch{/* Retry only the notification. No release or charge is retried here. */}
  const failures=ok?0:row.notice_failures+1
  const advance=ok||failures>=5
  const step=advance?(opened?3:delivered?2:1):row.notice_step
  await db.query(`UPDATE ${table} SET notice_step=$1,notice_after=$2,notice_failures=$3
   WHERE attempt=$4 AND notice_step=$5 AND state='queued'`,
   [step,advance?0:now+30*2**(failures-1),advance?0:failures,row.attempt,row.notice_step])
 }
}
