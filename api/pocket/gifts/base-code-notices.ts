import type {PoolClient} from 'pg'
import {isPocketId} from '../../../src/pocket/lib/pocketId.js'

type DB=Pick<PoolClient,'query'>
type Push=typeof import('../push-devices.js').sendPocketPush
type Verified={owner:string;beneficiary?:string;recipientId:string;limit:number;claimedCount:number;remaining:number;expiry:number}
const table='pocket_base_code_notices'

// One alert per pool. A community pool stores no opener identities.
// Concurrent attempts share a bounded finality check for the entire pool.
export async function codeNotices(db:DB,escrow:string,clock:()=>number){
 await db.query(`CREATE TABLE IF NOT EXISTS ${table} (
  escrow text NOT NULL, pool text NOT NULL, kind text NOT NULL, owner_id text,
  handle text, total integer, due bigint, attempts integer NOT NULL DEFAULT 0,
  PRIMARY KEY(escrow,pool))`)
 await db.query(`CREATE INDEX IF NOT EXISTS base_code_notices_due ON ${table}(escrow,due) WHERE due IS NOT NULL`)
 async function opened(pool:string,owner:string,handle:string){
  if(!owner||!isPocketId(handle))throw Error('Missing recipient')
  await db.query(`INSERT INTO ${table}(escrow,pool,kind,owner_id,handle,due)
   VALUES($1,$2,'opened',$3,$4,$5) ON CONFLICT DO NOTHING`,[escrow,pool,owner,handle,clock()])
 }
 async function watch(pool:string){
  await db.query(`INSERT INTO ${table}(escrow,pool,kind,due) VALUES($1,$2,'watch',$3)
   ON CONFLICT(escrow,pool) DO UPDATE SET due=LEAST(${table}.due,excluded.due),attempts=0
   WHERE ${table}.kind='watch'`,[escrow,pool,clock()+30])
 }
 async function complete(pool:string,gift:Verified){
  if(gift.beneficiary||gift.claimedCount!==gift.limit||gift.remaining!==0||gift.limit<1)return
  await db.query(`INSERT INTO ${table}(escrow,pool,kind,owner_id,total,due)
   VALUES($1,$2,'complete',$3,$4,$5) ON CONFLICT(escrow,pool) DO UPDATE
   SET kind='complete',owner_id=excluded.owner_id,total=excluded.total,due=excluded.due,attempts=0
   WHERE ${table}.kind='watch'`,[escrow,pool,gift.owner,gift.limit,clock()])
 }
 // The caller holds the Pocket notice advisory lock. A read never submits a claim.
 async function drain(send:Push,read:(pool:string)=>Promise<Verified|null>){
  const now=clock()
  const result=await db.query(`SELECT * FROM ${table} WHERE escrow=$1 AND due<=$2 ORDER BY due LIMIT 20`,[escrow,now])
  for(const entry of result.rows){
   const {pool,kind,owner_id,handle,total,attempts}=entry
   let done=false
   try{
    if(kind==='watch'){
     const gift=await read(pool)
     if(gift)await complete(pool,gift)
     done=!!gift&&(gift.remaining===0||!!gift.beneficiary)
    }else{
     const notice=kind==='opened'?{title:'Your gift was opened',body:'@'+handle+' opened your stock gift.'}:
      {title:'All gifts claimed',body:total===1?'Your stock gift has been claimed.':total===2?'Both recipients have claimed their stock gifts.':'All '+total+' recipients have claimed their stock gifts.'}
     done=await send(owner_id,'stock-code:'+escrow+':'+pool+':'+kind,{...notice,path:'/xstocks/portfolio'})
    }
   }catch{/* A temporary outage must not affect funding or redemption. */}
   const next=done||attempts>=4?null:now+30*2**attempts
   await db.query(`UPDATE ${table} SET due=$1,attempts=attempts+1
     WHERE escrow=$2 AND pool=$3 AND kind=$4 AND attempts=$5 AND due=$6`,[next,escrow,pool,kind,attempts,entry.due])
  }
 }
 return {opened,watch,complete,drain}
}
