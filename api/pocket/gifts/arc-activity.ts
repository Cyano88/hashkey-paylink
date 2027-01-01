import {formatUnits} from 'viem'
import {arcGiftFee} from '../../../src/pocket/lib/arcGiftSpec.js'
import type {PocketActivityRow} from '../../../src/pocket/models/pocketActivity.js'

type Query=(sql:string,params:unknown[])=>Promise<{rows:any[]}>
// Only settled events for the authenticated owner. No review secrets leave Postgres.
export async function arcGiftActivity(owner:string,query:Query,escrow:string){
 const {rows}=await query(`SELECT r.id,r.state,e.kind,e.tx,e.idx,e.units,e.recorded_ms,
 r.record->>'senderHandle' AS handle,r.record->'gateway'->>'feeUnits' AS gateway_fee,
 r.record->'bound'->'plan'->>'count' AS count,r.record->'bound'->'plan'->>'unlock' AS unlock,
 r.record->'bound'->'plan'->>'expiry' AS expiry,
 EXISTS(SELECT 1 FROM pocket_arc_gift_notices n WHERE n.tx='open:'||r.id AND n.idx=-1 AND n.kind='opened') AS opened
 FROM pocket_arc_gift_reviews r JOIN pocket_arc_gift_events e ON e.gift=r.id
 WHERE r.record->>'escrow'=$2 AND (
 (r.sender=$1 AND e.kind IN ('funded','refunded','returned')) OR
 (e.kind='claimed' AND (r.recipient=$1 OR EXISTS(
 SELECT 1 FROM pocket_arc_gift_claimants a WHERE a.gift=r.id AND a.owner_id=$1 AND a.wallet=e.recipient))))
 ORDER BY e.recorded_ms DESC NULLS LAST,r.created DESC LIMIT 500`,[owner,escrow])
 return rows.map((r):PocketActivityRow=>{
  const sent=r.kind==='funded',claim=r.kind==='claimed',units=BigInt(r.units)
  const title=sent?'Gift sent':claim?'Gift received':r.kind==='returned'?'Gift returned':'Gift refunded'
  return {eventId:'arc-gift:'+r.tx+':'+r.idx,providerReference:r.id,chain:'arc',txHash:r.tx,
   ts:Number(r.recorded_ms),source:'gift',settlementType:'gift',direction:sent?'out':'in',assetSymbol:'USDC',
   amount:formatUnits(units,6),payer:claim&&r.handle?'@'+r.handle:'Pocket Cash',memo:title,
   activityLabel:'Pocket Cash gift',paycrestStatus:'completed',
   giftState:sent?(r.state==='claimed'?'claimed':r.state==='refunded'?'refunded':'funded'):claim?'claimed':'refunded',
   ...(sent?{feeAmount:formatUnits(arcGiftFee(units)+BigInt(r.gateway_fee),6),giftCount:Number(r.count),giftUnlock:Number(r.unlock),giftExpiry:Number(r.expiry),giftOpened:r.opened}:{})}
 })
}
export function mergeArcGiftActivity(rows:PocketActivityRow[],gifts:PocketActivityRow[]){
 if(!gifts.length)return rows
 const key=(r:PocketActivityRow)=>r.chain==='arc'?r.txHash?.toLowerCase():undefined
 const dates=new Map(rows.map(r=>[key(r),r.ts]))
 const visible=gifts.map(g=>g.ts?g:{...g,ts:dates.get(key(g))??0}).filter(g=>g.ts>0)
 const events=new Set(visible.map(g=>g.eventId))
 const incoming=new Set(visible.map(g=>key(g)+':'+g.direction))
 return [...visible,...rows.filter(r=>{
  if(events.has(r.eventId))return false
  if(!incoming.has(key(r)+':'+r.direction))return true
  // Batched transactions can also contain unrelated transfers.
  return !!(r.assetSymbol&&r.assetSymbol.toUpperCase()!=='USDC')||!!(r.source&&!['wallet','wallet-transfer','wallet-deposit','wallet-send','wallet-receive','transfer','deposit','circle'].includes(r.source))
 })].sort((a,b)=>b.ts-a.ts)
}
