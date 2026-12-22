import type {VerifiedEvent} from './arc-settlement.js'
import type {ArcDependencies,ArcRecord} from './arc-routes.js'
type DB={query(sql:string,values?:unknown[]):Promise<{rows:any[]}>}
// Initialize only when explicitly provisioned. No DDL on normal app startup.
export async function initializeArcStore(db:DB){
 await db.query(`CREATE TABLE IF NOT EXISTS pocket_arc_gift_reviews (
   id text PRIMARY KEY, sender text NOT NULL, request_id text NOT NULL,
   recipient text, created bigint NOT NULL, record jsonb NOT NULL,
   UNIQUE(sender,request_id))`)
 await db.query(`ALTER TABLE pocket_arc_gift_reviews ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'reviewed',
   ADD COLUMN IF NOT EXISTS gateway_response integer, ADD COLUMN IF NOT EXISTS scan_from bigint, ADD COLUMN IF NOT EXISTS transfer_id text,
   ADD COLUMN IF NOT EXISTS claims integer NOT NULL DEFAULT 0`)
 await db.query(`CREATE TABLE IF NOT EXISTS pocket_arc_gift_events (
   tx text NOT NULL, idx integer NOT NULL, gift text NOT NULL REFERENCES pocket_arc_gift_reviews(id),
   kind text NOT NULL, units numeric(48,0) NOT NULL, recipient text NOT NULL, PRIMARY KEY(tx,idx))`)
 await db.query('ALTER TABLE pocket_arc_gift_events ADD COLUMN IF NOT EXISTS recorded_ms bigint')
 await db.query('CREATE INDEX IF NOT EXISTS pocket_arc_events_by_gift ON pocket_arc_gift_events(gift)')
 await db.query(`CREATE TABLE IF NOT EXISTS pocket_arc_gift_claimants (
   gift text NOT NULL REFERENCES pocket_arc_gift_reviews(id), wallet text NOT NULL,
   owner_id text NOT NULL, PRIMARY KEY(gift,wallet))`)
 await db.query('CREATE INDEX IF NOT EXISTS pocket_arc_claim_owner ON pocket_arc_gift_claimants(owner_id,gift)')
 await db.query("CREATE INDEX IF NOT EXISTS pocket_arc_claim_event ON pocket_arc_gift_events(gift,recipient) WHERE kind='claimed'")
 await db.query('ALTER TABLE pocket_arc_gift_reviews ADD COLUMN IF NOT EXISTS retry_after bigint NOT NULL DEFAULT 0')
 await db.query(`CREATE TABLE IF NOT EXISTS pocket_arc_gift_notices (
   tx text NOT NULL, idx integer NOT NULL, owner_id text NOT NULL, gift text NOT NULL,
   kind text NOT NULL, delivered_at timestamptz, PRIMARY KEY(tx,idx,owner_id))`)
 await db.query(`ALTER TABLE pocket_arc_gift_notices ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
   ADD COLUMN IF NOT EXISTS due bigint NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS skipped boolean NOT NULL DEFAULT false`)
 await db.query('CREATE INDEX IF NOT EXISTS pocket_arc_notice_due ON pocket_arc_gift_notices(due) WHERE delivered_at IS NULL AND NOT skipped AND attempts<5')
 await db.query("CREATE INDEX IF NOT EXISTS pocket_arc_recovery ON pocket_arc_gift_reviews ((record->>'escrow'),scan_from,id) WHERE state IN ('submitted','funded') AND scan_from IS NOT NULL")
 await db.query('CREATE INDEX IF NOT EXISTS pocket_arc_sent ON pocket_arc_gift_reviews(sender,created DESC)')
 await db.query('CREATE INDEX IF NOT EXISTS pocket_arc_received ON pocket_arc_gift_reviews(recipient,created DESC)')
}
export function decodeArcRecord(row:{record:ArcRecord}){
 const r=row.record
 return {...r,bound:{...r.bound,plan:{...r.bound.plan,amount:BigInt(r.bound.plan.amount)}}}
}
export function arcStore(db:DB):ArcDependencies['store']{
 return {
  async reserve(id,cursor){
   return (await db.query("UPDATE pocket_arc_gift_reviews SET state='submitted',scan_from=$2 WHERE id=$1 AND state='reviewed' RETURNING id",[id,cursor])).rows.length===1
  },
  async response(id,status){
   await db.query("UPDATE pocket_arc_gift_reviews SET gateway_response=$2 WHERE id=$1 AND state='submitted' AND transfer_id IS NULL",[id,status])
  },
  async track(id,transferId){
   await db.query('UPDATE pocket_arc_gift_reviews SET transfer_id=$2 WHERE id=$1 AND transfer_id IS NULL',[id,transferId])
  },
  async status(id){
   const row=(await db.query('SELECT state FROM pocket_arc_gift_reviews WHERE id=$1',[id])).rows[0]
   if(!row)throw Error('Unknown gift')
   return row.state
  },
  async find(sender,requestId){
   const row=(await db.query('SELECT record FROM pocket_arc_gift_reviews WHERE sender=$1 AND request_id=$2',[sender,requestId])).rows[0]
   return row?decodeArcRecord(row):undefined
  },
  async save(r){
   const sender=r.bound.sender.owner
   const data=JSON.stringify(r,(_,v)=>typeof v==='bigint'?String(v):v)
   const saved=await db.query(`INSERT INTO pocket_arc_gift_reviews(id,sender,request_id,recipient,created,record)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT(sender,request_id) DO NOTHING RETURNING record`,
      [r.bound.id,sender,r.requestId,r.bound.target?.owner??null,r.created,data])
   const row=saved.rows[0]??(await db.query('SELECT record FROM pocket_arc_gift_reviews WHERE sender=$1 AND request_id=$2',[sender,r.requestId])).rows[0]
   if(!row)throw Error('Review unavailable')
   return decodeArcRecord(row)
  },
  async read(id){
   const row=(await db.query('SELECT record FROM pocket_arc_gift_reviews WHERE id=$1',[id])).rows[0]
   return row?decodeArcRecord(row):undefined
  },
  async opened(id,owner){
   const result=await db.query(`INSERT INTO pocket_arc_gift_notices(tx,idx,owner_id,gift,kind)
    SELECT 'open:'||id,-1,sender,id,'opened' FROM pocket_arc_gift_reviews
    WHERE id=$1 AND recipient=$2 AND state='funded'
    ON CONFLICT DO NOTHING RETURNING gift`,[id,owner])
   return result.rows.length===1
  },
  async linkClaim(id,wallet,owner){
   const result=await db.query(`INSERT INTO pocket_arc_gift_claimants(gift,wallet,owner_id) VALUES($1,$2,$3)
     ON CONFLICT(gift,wallet) DO UPDATE SET owner_id=excluded.owner_id
     WHERE pocket_arc_gift_claimants.owner_id=excluded.owner_id RETURNING gift`,[id,wallet,owner])
   if(!result.rows.length)throw Error('Claim account changed')
  },
  async history(owner,escrow,cursor){
   const values=[owner,escrow??null,cursor?.created??null,cursor?.id??null]
   const {rows}=await db.query(`SELECT r.record,r.state,r.transfer_id,r.gateway_response,c.owner_id IS NOT NULL AS received,
    EXISTS(SELECT 1 FROM pocket_arc_gift_notices n WHERE n.tx='open:'||r.id AND n.idx=-1 AND n.kind='opened') AS opened
    FROM pocket_arc_gift_reviews r
    LEFT JOIN (SELECT DISTINCT a.gift,a.owner_id FROM pocket_arc_gift_claimants a
      JOIN pocket_arc_gift_events e ON e.gift=a.gift AND e.recipient=a.wallet AND e.kind='claimed'
      WHERE a.owner_id=$1) c ON c.gift=r.id
    WHERE ((r.sender=$1 AND r.state<>'reviewed') OR (r.recipient=$1 AND r.state IN ('funded','claimed')) OR c.owner_id IS NOT NULL)
      AND ($2::text IS NULL OR r.record->>'escrow'=$2)
      AND ($3::bigint IS NULL OR (r.created,r.id)<($3::bigint,$4::text))
    ORDER BY r.created DESC,r.id DESC LIMIT 51`,values)
   return rows.map(row=>({...decodeArcRecord(row),opened:row.opened,communityClaim:row.received,status:row.received?'claimed':row.state,
     dispatch:row.state==='submitted'?(row.transfer_id?'accepted':[400,422].includes(row.gateway_response)?'rejected':'unknown'):undefined}))
  }
 }
}

// A receipt, its balance transition and its notification are one database transaction.
// A claim arriving before funding must be retried by the event consumer.
export async function applyArcEvent(transaction:<T>(run:(db:DB)=>Promise<T>)=>Promise<T>,id:string,event:VerifiedEvent){
 if(event.giftId!==id)throw Error('Arc gift receipt mismatch')
 return transaction(async db=>{
  const row=(await db.query('SELECT record,state,claims FROM pocket_arc_gift_reviews WHERE id=$1 FOR UPDATE',[id])).rows[0]
  if(!row)throw Error('Unknown Arc gift')
  const r=decodeArcRecord(row),{plan}=r.bound
  const inserted=await db.query(`INSERT INTO pocket_arc_gift_events(tx,idx,gift,kind,units,recipient,recorded_ms)
    VALUES ($1,$2,$3,$4,$5,$6,floor(extract(epoch from clock_timestamp())*1000)::bigint) ON CONFLICT DO NOTHING RETURNING gift`,
    [event.hash,event.index,id,event.kind,String(event.units),event.recipient])
  if(!inserted.rows.length)return false
  const start=event.kind==='funded'||event.kind==='returned'
  if(start?!['reviewed','submitted'].includes(row.state):row.state!=='funded')throw Error('Unexpected Arc gift transition')
  const claims=row.claims+(event.kind==='claimed'?1:0)
  if(claims>plan.count||event.kind==='refunded'&&event.units!==plan.amount*BigInt(plan.count-claims))
    throw Error('Unreconciled gift balance')
  const state=event.kind==='claimed'&&claims<plan.count?'funded':event.kind
  await db.query('UPDATE pocket_arc_gift_reviews SET state=$1,claims=$2 WHERE id=$3',[state,claims,id])
  const owner=event.kind==='funded'?r.bound.target?.owner:r.bound.sender.owner
  if(owner)await db.query(`INSERT INTO pocket_arc_gift_notices(tx,idx,owner_id,gift,kind) VALUES($1,$2,$3,$4,$5)`,
   [event.hash,event.index,owner,id,event.kind])
  return true
 })
}
