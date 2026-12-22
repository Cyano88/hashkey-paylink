import {getAddress,type Address,type PublicClient} from 'viem'
import {applyArcEvent,decodeArcRecord} from './arc-store.js'
import {arcEvents,verifiedArcEvents} from './arc-settlement.js'

export type ArcReader=Pick<PublicClient,'getChainId'|'getBlock'|'getTransactionReceipt'|'getLogs'>
type DB=Parameters<Parameters<Parameters<typeof applyArcEvent>[0]>[0]>[0]
type Transaction=Parameters<typeof applyArcEvent>[0]

// One bounded log query per batch. A failed read leaves its cursor untouched.
// Cursor writes cover only the rows selected before scanning, never concurrent submissions.
export async function recoverArcGifts(db:DB,transaction:Transaction,client:ArcReader,escrow:Address,handler:Address){
 const {rows}=await db.query(`SELECT id,record,scan_from FROM pocket_arc_gift_reviews
   WHERE record->>'escrow'=$1 AND state IN ('submitted','funded') AND scan_from IS NOT NULL
   AND retry_after<=extract(epoch from now())
   AND (state='funded' OR transfer_id IS NOT NULL OR COALESCE(gateway_response,0) NOT IN (400,422))
   ORDER BY scan_from,id LIMIT 200`,[escrow])
 if(!rows.length)return 0
 if(await client.getChainId()!==5042)throw Error('Wrong recovery network')
 const head=await client.getBlock({blockTag:'finalized'})
 if(head.number==null||!head.hash)throw Error('Finalized block unavailable')
 const fromBlock=BigInt(rows[0].scan_from)
 if(fromBlock>head.number)return 0
 const toBlock=head.number<fromBlock+999n?head.number:fromBlock+999n
 const batch=rows.filter(r=>BigInt(r.scan_from)<=toBlock)
 const blocked=new Set<string>()
 const cursors=new Map<string,bigint>()
 const byKey=new Map<string,ReturnType<typeof decodeArcRecord>>()
 for(const row of batch){
   try{
     const record=decodeArcRecord(row)
     if(record.bound.id!==row.id||record.escrow!==escrow)throw Error('Invalid recovery row')
     cursors.set(row.id,BigInt(row.scan_from))
     byKey.set(getAddress(handler)+':'+record.gateway.hash,record)
     byKey.set(getAddress(escrow)+':'+row.id,record)
   }catch{blocked.add(row.id)}
 }
 const logs=await client.getLogs({address:[escrow,handler],events:arcEvents,fromBlock,toBlock,strict:true})
 logs.sort((a,b)=>a.blockNumber===b.blockNumber?a.logIndex-b.logIndex:a.blockNumber<b.blockNumber?-1:1)
 let applied=0
 for(const log of logs){
   // A missing identifier makes the whole provider response unsafe to checkpoint.
   if(!log.topics?.[1]||!/^0x[0-9a-f]{64}$/i.test(log.topics[1]))throw Error('Missing Arc event identity')
   const record=byKey.get(getAddress(log.address)+':'+log.topics[1].toLowerCase())
   if(!record)continue
   const id=record.bound.id
   if(blocked.has(id))continue
   try{
     if(log.removed||!log.blockHash||!log.transactionHash||log.logIndex==null||log.blockNumber==null||
       log.blockNumber<fromBlock||log.blockNumber>toBlock)throw Error('Incomplete Arc log')
     if(log.blockNumber<cursors.get(id)!)continue
     const events=await verifiedArcEvents(client,handler,record,log.transactionHash)
     const event=events.find(e=>e.index===log.logIndex)
     if(!event)throw Error('Unverified gift receipt')
     if(await applyArcEvent(transaction,id,event))applied++
   }catch{blocked.add(id)}
 }
 if(blocked.size){
   await db.query(`UPDATE pocket_arc_gift_reviews SET retry_after=floor(extract(epoch from now()))::bigint+60
     WHERE id=ANY($1::text[]) AND state IN ('submitted','funded')`,[Array.from(blocked)])
   console.warn('[cash-gifts] deferred receipt checks',blocked.size)
 }
 await db.query(`UPDATE pocket_arc_gift_reviews SET scan_from=$1
   WHERE id=ANY($2::text[]) AND scan_from BETWEEN $3 AND $4 AND state IN ('submitted','funded')`,
   [String(toBlock+1n),batch.map(row=>row.id).filter(id=>!blocked.has(id)),String(fromBlock),String(toBlock)])
 return applied
}
