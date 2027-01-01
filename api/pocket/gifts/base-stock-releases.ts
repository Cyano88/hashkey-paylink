import type {PoolClient} from 'pg'
import type {Provider} from 'ethers'
import {FundingMismatch,processBaseRelease,verifiedDelivery, type ReleaseAdapter} from './base-release-engine.js'
import {verifiedBaseFunding} from './base-stock-receipt.js'

type DB=Pick<PoolClient,'query'>
type Evidence=Parameters<typeof verifiedBaseFunding>
type Scope=Evidence[1]
export type BaseReleaseRuntime={
 deployment:Scope
 // Check network and pinned runtime code before any jobs, without polling on idle ticks.
 verifyDeployment():Promise<{chainId:number;escrow:string;codeHash:string;treasury:string}>
 adapter:ReleaseAdapter
}
const table='pocket_base_stock_releases'
const health='pocket_base_release_health'
const schema=[
 `CREATE TABLE IF NOT EXISTS ${health}(chain_id integer PRIMARY KEY, failures integer NOT NULL, retry_at bigint NOT NULL)`,
 `CREATE TABLE IF NOT EXISTS ${table} (
  escrow text NOT NULL, id text NOT NULL, funding_hash text NOT NULL,
  recipient text NOT NULL, asset text NOT NULL, units text NOT NULL, unlock_at bigint NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','checking','blocked','review','released')),
  due bigint, attempt integer NOT NULL DEFAULT 0, checks integer NOT NULL DEFAULT 0,
  attempt_hash text, delivery_hash text, PRIMARY KEY(escrow,id),
  CHECK((state IN ('waiting','checking'))=(due IS NOT NULL)),
  CHECK((state='released')=(delivery_hash IS NOT NULL))
 )`,
 `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS review_only boolean NOT NULL DEFAULT false`,
 `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS recoverable boolean NOT NULL DEFAULT false`,
 `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS cycle_start integer NOT NULL DEFAULT 0`,
 `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS watch_at bigint`,
 `UPDATE ${table} SET watch_at=0 WHERE state IN ('review','blocked') AND watch_at IS NULL`,
 `CREATE INDEX IF NOT EXISTS pocket_base_stock_watch ON ${table}(escrow,watch_at,id) WHERE watch_at IS NOT NULL`,
 `CREATE INDEX IF NOT EXISTS pocket_base_stock_due ON ${table}(escrow,due,id) WHERE due IS NOT NULL`
]
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
function matches(d:Scope,live:Awaited<ReturnType<BaseReleaseRuntime['verifyDeployment']>>){
 return live.chainId===8453&&same(d.escrow,live.escrow)&&same(d.codeHash,live.codeHash)&&same(d.treasury,live.treasury)
}
async function verify(runtime:BaseReleaseRuntime){
 const d=runtime.deployment
 if(![d.escrow,d.treasury].every(x=>/^0x[0-9a-f]{40}$/i.test(x)&&BigInt(x)!==0n)||
  same(d.escrow,d.treasury)||!/^0x[0-9a-f]{64}$/i.test(d.codeHash)||BigInt(d.codeHash)===0n||
  !matches(d,await runtime.verifyDeployment()))throw Error('Unexpected Base stock deployment')
}

export async function initializeBaseReleases(db:DB,runtime:BaseReleaseRuntime){
 await verify(runtime)
 for(const sql of schema)await db.query(sql)
}

// Call using the funding reconciler's transaction so its cursor and this row commit together.
export class BaseFundingConflict extends Error {}
export async function enqueueBaseFunding(db:DB,runtime:BaseReleaseRuntime,...proof:Evidence){
 const [gift,d]=proof
 if(!matches(runtime.deployment,{...d,chainId:8453}))throw Error('Wrong Base escrow')
 let job:ReturnType<typeof verifiedBaseFunding>
 try{job=verifiedBaseFunding(...proof)}
 catch(error){throw new BaseFundingConflict(error instanceof Error?error.message:'Funding evidence mismatch')}
 const result=await db.query(`INSERT INTO ${table}
  (escrow,id,funding_hash,recipient,asset,units,unlock_at,due)
  VALUES($1,$2,$3,$4,$5,$6,$7,$7) ON CONFLICT(escrow,id) DO NOTHING`,
  [job.escrow.toLowerCase(),job.id,job.transactionHash.toLowerCase(),gift.recipient.toLowerCase(),
   gift.asset.toLowerCase(),gift.units.toString(),job.unlockAt])
 if(result.rowCount===1)return true
 const existing=await db.query(`SELECT 1 FROM ${table} WHERE escrow=$1 AND id=$2 AND funding_hash=$3
  AND recipient=$4 AND asset=$5 AND units=$6 AND unlock_at=$7`,
  [job.escrow.toLowerCase(),job.id,job.transactionHash.toLowerCase(),gift.recipient.toLowerCase(),
   gift.asset.toLowerCase(),gift.units.toString(),job.unlockAt])
 if(existing.rows.length!==1)throw new BaseFundingConflict('Conflicting Base gift evidence')
 return false
}

// Only the previously persisted Circle operation supplies the transaction hash.
// Provider status alone cannot mark a gift funded. Verify the mined logs and canonical block.
export async function reconcileBaseFunding(
 db:DB,runtime:BaseReleaseRuntime,provider:Pick<Provider,'getNetwork'|'getBlock'|'getTransactionReceipt'>,
 gift:Evidence[0],plan:Evidence[2],transactionHash:string
){
 if(!/^0x[0-9a-f]{64}$/i.test(transactionHash)||BigInt(transactionHash)===0n)throw Error('Invalid funding hash')
 if((await provider.getNetwork()).chainId!==8453n)throw Error('Unexpected funding chain')
 const receipt=await provider.getTransactionReceipt(transactionHash)
 if(!receipt)return 'pending'
 if(!same(receipt.hash,transactionHash)||!Number.isSafeInteger(receipt.blockNumber)||receipt.blockNumber<=0)
  throw Error('Unexpected funding receipt')
 const head=await provider.getBlock('finalized')
 if(!head?.hash||!Number.isSafeInteger(head.number)||receipt.blockNumber>head.number)return 'pending'
 const canonical=await provider.getBlock(receipt.blockNumber)
 if(!canonical?.hash||!same(canonical.hash,receipt.blockHash))return 'pending'
 if(receipt.status===0)return 'reverted'
 if(receipt.status!==1)return 'pending'
 await verify(runtime)
 const queued=await enqueueBaseFunding(db,runtime,gift,runtime.deployment,plan,
  {hash:receipt.hash,status:1,blockNumber:receipt.blockNumber,blockHash:receipt.blockHash,
   logs:receipt.logs.map(l=>({address:l.address,data:l.data,topics:l.topics,removed:l.removed,transactionHash:l.transactionHash}))},
  {chainId:8453,transactionHash,canonicalBlockHash:canonical.hash,finalizedHead:head.number})
 return queued?'queued':'already-queued'
}

// Run on an autocommit connection. Prepared transaction identities must commit before broadcast.
export async function runBaseReleases(db:DB,runtime:BaseReleaseRuntime,now=Math.floor(Date.now()/1000)){
 if(!Number.isSafeInteger(now)||now<=0)throw Error('Invalid scheduler time')
 const escrow=runtime.deployment.escrow.toLowerCase()
 const cooldown=await db.query(`SELECT failures,retry_at FROM ${health} WHERE chain_id=8453`)
 if(Number(cooldown.rows[0]?.retry_at)>now)return
 const due=await db.query(`SELECT id FROM ${table} WHERE escrow=$1 AND due<=$2 ORDER BY due,id LIMIT 40`,[escrow,now])
 const watching=await db.query(`SELECT id FROM ${table} WHERE escrow=$1 AND watch_at<=$2
   AND state IN ('review','blocked') ORDER BY watch_at,id LIMIT 8`,[escrow,now])
 if(!due.rows.length&&!watching.rows.length)return
 try{
  await read(verify(runtime))
 }catch(error){
  const failures=Math.min(7,Number(cooldown.rows[0]?.failures??0)+1)
  const retryAt=now+Math.min(1800,30*2**failures)
  await db.query(`INSERT INTO ${health}(chain_id,failures,retry_at) VALUES(8453,$1,$2)
   ON CONFLICT(chain_id) DO UPDATE SET failures=excluded.failures,retry_at=excluded.retry_at`,[failures,retryAt])
  throw error
 }
 if(cooldown.rows.length)await db.query(`DELETE FROM ${health} WHERE chain_id=8453 AND retry_at<=$1`,[now])
 // Bound reads only. Signing and broadcast must remain serialized until settled.
 async function read<T>(action:Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined
  try{return await Promise.race([action,new Promise<never>((_,reject)=>{
   timer=setTimeout(()=>reject(Error('Base read deferred')),15000)
  })])}finally{clearTimeout(timer)}
 }
 // Parallel receipt and eligibility reads. Only one worker may prepare/broadcast for the shared payer at once.
 let payer=Promise.resolve()
 async function runOne(id:string){
  const {rows}=await db.query(`UPDATE ${table} SET due=$3,attempt=attempt+1
    WHERE escrow=$1 AND id=$2 AND due<=$4
    RETURNING id,state,attempt,cycle_start,review_only,recoverable,checks,attempt_hash AS "attemptHash",recipient,asset,units,unlock_at`,
    [escrow,id,now+120,now])
  const row=rows[0]
  if(!row)return
  const a=runtime.adapter
  let unlock:(()=>void)|undefined
  async function reservePayer(){
   const previous=payer
   payer=new Promise<void>(resolve=>{unlock=resolve})
   await previous
  }
  function serialized(tx:Awaited<ReturnType<ReleaseAdapter['prepare']>>){
   return {hash:tx.hash,async broadcast(){
    try{return await tx.broadcast()}finally{unlock?.();unlock=undefined}
   }}
  }
  const adapter:ReleaseAdapter={
   async readConfirmed(key){
    const gift=await read(a.readConfirmed(key))
    if(!same(row.recipient,gift.recipient)||!same(row.asset,gift.asset)||
      BigInt(row.units)!==gift.units||Number(row.unlock_at)!==gift.unlockAt)throw new FundingMismatch('Gift differs from funding')
    return gift
   },
   async prepare(key){await reservePayer();return serialized(await a.prepare(key))},
   async restore(key,hash){if(!a.restore)return null;await reservePayer();const saved=await read(a.restore(key,hash));return saved?serialized(saved):null},
   canRelease:key=>read(a.canRelease(key)),
   receipt:hash=>read(a.receipt(hash)),delivery:(key,hash)=>read(a.delivery(key,hash))
  }
  try{await processBaseRelease({...row,attempt:row.attempt-row.cycle_start},escrow,now,adapter,async(state,at,hash,checks,delivery,recoverable=false)=>{
   let changed
   try{
    changed=await db.query(`UPDATE ${table} SET state=$4,due=$5,attempt_hash=$6,checks=$7,delivery_hash=$8,watch_at=$9,recoverable=$10
     WHERE escrow=$1 AND id=$2 AND attempt=$3 AND state IN ('waiting','checking')`,
    [escrow,id,row.attempt,state,at,hash,checks,delivery,
     state==='review'||state==='blocked'?now+300:null,recoverable])
   }catch(error){
    // If the commit succeeded but its acknowledgement was lost, the same running
    // attempt still holds the prepared transaction. Never infer success from a timeout.
    if(state!=='checking'||checks!==0||!hash||row.state!=='waiting')throw error
    const saved=await db.query(`SELECT 1 FROM ${table}
     WHERE escrow=$1 AND id=$2 AND attempt=$3 AND state='checking'
       AND attempt_hash=$4 AND checks=0 AND due=$5`,[escrow,id,row.attempt,hash,at])
    return saved.rows.length===1
   }
   if(changed.rowCount===1&&(state==='blocked'||state==='review'))console.warn('[base-stock-gifts]',state,id)
   return changed.rowCount===1
  })}finally{unlock?.()}
 }
 // Terminal holds can still be claimed by the recipient. Never sign or submit from this path.
 async function watch(id:string){
  const result=await db.query(`UPDATE ${table} SET watch_at=$3 WHERE escrow=$1 AND id=$2
   AND state IN ('review','blocked') AND watch_at<=$4 RETURNING attempt,attempt_hash,recipient,asset,units,unlock_at`,
   [escrow,id,now+3600,now])
  const row=result.rows[0]
  if(!row)return
  const gift=await read(runtime.adapter.readConfirmed(id))
  if(gift.released!==true||!same(row.recipient,gift.recipient)||!same(row.asset,gift.asset)||
     BigInt(row.units)!==gift.units||Number(row.unlock_at)!==gift.unlockAt)return
  const r=await read(runtime.adapter.delivery(id,row.attempt_hash))
  if(!r||!verifiedDelivery(r,escrow,id,gift))return
  await db.query(`UPDATE ${table} SET state='released',delivery_hash=$4,watch_at=null
   WHERE escrow=$1 AND id=$2 AND attempt=$3 AND state IN ('review','blocked')`,[escrow,id,row.attempt,r.hash])
 }
 const jobs=[...watching.rows.map(r=>()=>watch(r.id)),...due.rows.map(r=>()=>runOne(r.id))]
 let cursor=0,errors=0
 async function drain(){
  while(cursor<jobs.length){
   const job=jobs[cursor++]
   try{await job()}catch{errors++}
  }
 }
 await Promise.all(Array.from({length:Math.min(4,jobs.length)},drain))
 if(errors)throw Error('Base release checks deferred')
}
let active:BaseReleaseRuntime|undefined
let funding:((db:DB)=>Promise<void>)|undefined
let manualClaims=false
let connecting=false
export async function connectBaseReleases(db:DB,runtime:BaseReleaseRuntime,drainFunding?:(db:DB)=>Promise<void>,manual=false){
 if(active||connecting)throw Error('Base stock release worker already configured')
 connecting=true
 try{
  await initializeBaseReleases(db,runtime)
  manualClaims=manual
  funding=drainFunding
  active=runtime
 }finally{connecting=false}
}
export async function drainBaseReleases(lock:typeof import('../../render-durable-store.js').withDurableSessionLock){
 const runtime=active
 if(!runtime)return
 const tasks=manualClaims?[]:[lock('pocket:gifts:base-stock-release',client=>runBaseReleases(client,runtime))]
 if(funding)tasks.push(lock('pocket:gifts:base-stock-funding',funding))
 const results=await Promise.allSettled(tasks)
 if(results.some(r=>r.status==='rejected'))throw Error('Base gifts deferred')
}


// Internal reconciliation only. A review job can re-enter checking, never a new submission.
// A blocked job can resume only after a confirmed claim or a successful new eligibility check.
export async function revisitBaseRelease(db:DB,runtime:BaseReleaseRuntime,id:string,now=Math.floor(Date.now()/1000)){
 if(!/^0x[0-9a-f]{64}$/.test(id)||!Number.isSafeInteger(now)||now<=0)throw Error('Invalid release')
 const escrow=runtime.deployment.escrow.toLowerCase()
 const {rows}=await db.query(`SELECT state,attempt FROM ${table}
   WHERE escrow=$1 AND id=$2 AND state IN ('blocked','review')`,[escrow,id])
 const row=rows[0]
 if(!row)return false
 await verify(runtime)
 const gift=await runtime.adapter.readConfirmed(id)
 let state='checking'
 if(row.state==='blocked'&&gift.released===false){
  if(await runtime.adapter.canRelease(id)!==true)return false
  state='waiting'
 }
 const result=await db.query(`UPDATE ${table} SET state=$5,checks=0,cycle_start=attempt,review_only=($5='checking'),recoverable=false,due=$6,watch_at=null
  WHERE escrow=$1 AND id=$2 AND state=$3 AND attempt=$4`,[escrow,id,row.state,row.attempt,state,now])
 return result.rowCount===1
}
