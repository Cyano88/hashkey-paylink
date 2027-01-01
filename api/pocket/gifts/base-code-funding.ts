import {codeNotices} from './base-code-notices.js'
import {randomBytes} from 'node:crypto'
import {AbiCoder,Interface,ZeroAddress,getAddress,keccak256,parseUnits,type Provider} from 'ethers'
import type {PoolClient} from 'pg'
type GiftOrder={symbol:string;quantity:string;fee:string;total:string;recipients:{id:string;message:string;time?:{months:number;seconds:number}}[];community?:{count:number;message:string};claimDays:number}
import {baseStocks} from '../base-stock-assets.js'
import {isPocketId} from '../../../src/pocket/lib/pocketId.js'
import {baseStockGiftAmounts} from '../../../src/pocket/lib/baseStockGiftAmounts.js'
import {GiftError} from './types.js'

const abi=new Interface([
 'function checkReview(address,uint256,uint64)',
 'function approve(address,uint256)',
 'function fund(bytes32,address,address,uint128,uint32,uint64,uint64)',
 'function executeBatch((address target,uint256 value,bytes data)[] calls)'
])
type Row={id:string;beneficiary?:string;recipient:string;message:string;unlock:number;expiry:number;limit:number;salt:string;pool:string}
type Plan={sender:string;walletId:string;symbol:string;asset:string;quantity:string;fee:string;total:string;units:string;ratio:string;deadline:number;rows:Row[];callData:string}
type Services={
 db:Pick<PoolClient,'query'>;escrow:string;claimDays:number;maxRecipients:number
 recipient:(id:string)=>Promise<{owner:string;address:string}>
 snapshot:(owner:string,asset:string)=>Promise<{chainId:number;sender:string;walletId:string;ratio:bigint;balance:bigint;fee:(principal:bigint)=>Promise<bigint>}>
 eligible:(owner:string,asset:string)=>Promise<boolean>
 // This reader must use canonical, finalized Base state from the pinned deployment.
 finalized:(pool:string)=>Promise<{sender:string;asset:string;recipient:string;units:bigint;unlockAt:number;expiry:number;remaining:number;claimed:number}|null>
 // Only an explicit absence at a finalized block past the on-chain deadline
 // allows another attempt. An unavailable or lagging provider cannot retire it.
 absentAtFinality:(escrow:string,pools:string[],deadline:number)=>Promise<boolean>
 now?:()=>number
}
const fail=():never=>{throw new GiftError(409,'Check the gift details and try again.')}
const scale=10n**18n
const amount=(s:string)=>typeof s==='string'&&/^\d{1,26}(\.\d{1,8})?$/.test(s)?parseUnits(s,8):fail()
const table='pocket_base_code_reviews'
export function finalizedCodeAbsence(provider:Pick<Provider,'getNetwork'|'getBlock'|'getCode'|'call'>,runtimeHash:string){
 const pools=new Interface(['function pools(bytes32) view returns(address,address,address,uint128,uint64,uint64,uint32,uint32)'])
 return async(escrow:string,ids:string[],deadline:number)=>{
  const block=await provider.getBlock('finalized')
  if(!block?.hash||!ids.length||block.timestamp<deadline||(await provider.getNetwork()).chainId!==8453n)return false
  const code=await provider.getCode(escrow,block.number)
  if(code==='0x'||keccak256(code)!==runtimeHash)return false
  for(const id of ids){
   const raw=await provider.call({to:escrow,data:pools.encodeFunctionData('pools',[id]),blockTag:block.number})
   if(pools.decodeFunctionResult('pools',raw)[0]!==ZeroAddress)return false
  }
  return (await provider.getBlock(block.number))?.hash===block.hash
 }
}
export async function stockCodeFunding(d:Services){
 const escrow=getAddress(d.escrow)
 const now=()=>Math.floor((d.now??Date.now)()/1000)
 if(!Number.isSafeInteger(d.claimDays)||d.claimDays<1||!Number.isSafeInteger(d.maxRecipients)||d.maxRecipients<1||escrow===ZeroAddress)fail()
 await d.db.query(`CREATE TABLE IF NOT EXISTS ${table}(
  id text PRIMARY KEY, owner_id text NOT NULL, escrow text NOT NULL, plan jsonb NOT NULL,
  state text NOT NULL DEFAULT 'reviewed', challenge text)`)
 await d.db.query(`CREATE INDEX IF NOT EXISTS base_code_reviews_pools ON ${table} USING gin ((plan->'rows'))`)
 await d.db.query(`CREATE TABLE IF NOT EXISTS pocket_base_code_refunds(
    escrow text NOT NULL,pool text NOT NULL,expiry bigint NOT NULL,due bigint,tx text,
    attempts integer NOT NULL DEFAULT 0,PRIMARY KEY(escrow,pool))`)
 await d.db.query(`CREATE INDEX IF NOT EXISTS base_code_refunds_due ON pocket_base_code_refunds(escrow,due) WHERE due IS NOT NULL`)
 await d.db.query(`CREATE TABLE IF NOT EXISTS pocket_base_claim_attempts(
    owner_id text NOT NULL,escrow text NOT NULL,pool text NOT NULL,last_attempt bigint NOT NULL,
    PRIMARY KEY(owner_id,escrow,pool))`)
 async function trackClaim(owner:string,pool:string){
  await d.db.query(`INSERT INTO pocket_base_claim_attempts(owner_id,escrow,pool,last_attempt)
    VALUES($1,$2,$3,$4) ON CONFLICT(owner_id,escrow,pool) DO UPDATE SET last_attempt=excluded.last_attempt`,
    [owner,escrow,pool,now()])
 }
 async function received(owner:string){
  const rows=await d.db.query(`SELECT pool FROM pocket_base_claim_attempts WHERE owner_id=$1 AND escrow=$2
   ORDER BY last_attempt DESC,pool LIMIT 25`,[owner,escrow])
  return rows.rows.map(r=>String(r.pool))
 }
 await d.db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS funding_verified boolean NOT NULL DEFAULT false`)
 // Existing pending plans are picked up once on upgrade. No secrets or
 // approval credentials are persisted in the recovery schedule.
 await d.db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS recovery_due bigint DEFAULT 0,
   ADD COLUMN IF NOT EXISTS recovery_checks integer NOT NULL DEFAULT 0,
   ADD COLUMN IF NOT EXISTS recovered_at bigint`)
 await d.db.query(`CREATE INDEX IF NOT EXISTS base_code_due ON ${table}(escrow,recovery_due,id)
    WHERE state='pending' AND recovery_due IS NOT NULL`)
 await d.db.query(`CREATE INDEX IF NOT EXISTS base_code_owner_due ON ${table}(escrow,owner_id,recovery_due)
    WHERE state='pending' AND recovery_due IS NOT NULL`)
 const notices=await codeNotices(d.db,escrow,now)
 async function build(owner:string,o:GiftOrder,old?:Plan):Promise<Plan>{
  if(!owner||!o||!Array.isArray(o.recipients)||o.claimDays!==d.claimDays||
    !Object.prototype.hasOwnProperty.call(baseStocks,o.symbol))fail()
  const community=o.community
  const n=community?community.count:o.recipients.length
  if(!Number.isSafeInteger(n)||n<1||n>d.maxRecipients||n>0xffffffff||community&&o.recipients.length)fail()
  const asset=getAddress(baseStocks[o.symbol].address)
  const qty=amount(o.quantity)
  if(qty<=0n||!await d.eligible(owner,asset))fail()
  const s=await d.snapshot(owner,asset)
  const sender=getAddress(s.sender)
  if(!s.walletId||s.chainId!==8453||s.ratio<=0n||sender===ZeroAddress||sender===escrow)fail()
  const units=(qty*scale+s.ratio-1n)/s.ratio
  if(units<=0n||units>=1n<<128n||units*s.ratio/scale!==qty)throw new GiftError(409,'Choose a different share amount.')
  const count=BigInt(community?n:1)
  const principal=units*count
  const fee=baseStockGiftAmounts(principal).fee
  if(await s.fee(principal)!==fee)fail()
  const charges=fee*BigInt(community?1:n)
  const debit=units*BigInt(n)+charges
  if(debit>s.balance)throw new GiftError(409,'Not enough shares for the gift and fee.')
  if(amount(o.fee)!==charges*s.ratio/scale||amount(o.total)!==debit*s.ratio/scale)fail()
  const deadline=old?.deadline??now()+120
  const calls=[[escrow,0n,abi.encodeFunctionData('checkReview',[asset,s.ratio,deadline])],
    ...[0n,debit].map(v=>[asset,0n,abi.encodeFunctionData('approve',[escrow,v])])]
  const rows:Row[]=[]
  const seen=new Set([owner,sender,escrow,ZeroAddress])
  for(let i=0;i<(community?1:n);i++){
   const person=o.recipients[i]
   const id=community?'community':person?.id
   const message=community?community.message:person?.message
   if(typeof message!=='string'||message.length>160||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(message))fail()
   const unlock=person?.time?.seconds??0
   const date=new Date(now()*1000),month=date.getUTCMonth()
   date.setUTCFullYear(date.getUTCFullYear()+1)
   if(date.getUTCMonth()!==month)date.setUTCDate(0)
   if(!Number.isSafeInteger(unlock)||unlock&& (unlock<=deadline||unlock>date.getTime()/1000)||person?.time&&!unlock)fail()
   let beneficiary:string|undefined,recipient=ZeroAddress
   if(!community){
    if(typeof id!=='string'||!isPocketId(id))fail()
    const link=await d.recipient(id)
    recipient=getAddress(link.address);beneficiary=link.owner
    if(!beneficiary||seen.has(beneficiary)||seen.has(recipient)||!await d.eligible(beneficiary,asset))fail()
    seen.add(beneficiary);seen.add(recipient)
   }
   const expiry=(unlock||deadline-120)+d.claimDays*86400
   const salt=old?.rows[i]?.salt??'0x'+randomBytes(32).toString('hex')
   const pool=keccak256(AbiCoder.defaultAbiCoder().encode(['address','bytes32'],[sender,salt]))
   rows.push({id,beneficiary,recipient,message,unlock,expiry,limit:Number(count),salt,pool})
   calls.push([escrow,0n,abi.encodeFunctionData('fund',[salt,asset,recipient,units,count,unlock,expiry])])
  }
  if(deadline<=now())fail()
  return {sender,walletId:s.walletId,symbol:o.symbol,asset,quantity:o.quantity,fee:o.fee,total:o.total,
   units:String(units),ratio:String(s.ratio),deadline,rows,callData:abi.encodeFunctionData('executeBatch',[calls])}
 }
 async function review(owner:string,o:GiftOrder,id:string){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))fail()
  const plan=await build(owner,o)
  const inserted=await d.db.query(`INSERT INTO ${table}(owner_id,escrow,id,plan) VALUES($1,$2,$3,$4)
   ON CONFLICT DO NOTHING RETURNING id`,[owner,escrow,id,JSON.stringify(plan)])
  if(!inserted.rows.length)fail()
  return {id,deadline:plan.deadline,quantity:plan.quantity,symbol:plan.symbol,fee:plan.fee,total:plan.total,
   recipients:plan.rows.map(({id,unlock,limit})=>({id,unlock,limit}))}
 }
 async function read(owner:string,id:string){
  const {rows}=await d.db.query(`SELECT plan,state FROM ${table} WHERE owner_id=$1 AND escrow=$2 AND id=$3`,[owner,escrow,id])
  if(!rows.length)fail()
  return {plan:rows[0].plan as Plan,state:rows[0].state as string}
 }
 async function validate(owner:string,id:string){
  const {plan:p,state}=await read(owner,id)
  if(state!=='reviewed'||p.deadline<=now())fail()
  const community=p.rows[0].recipient===ZeroAddress
  const o={symbol:p.symbol,quantity:p.quantity,fee:p.fee,total:p.total,claimDays:d.claimDays,
   community:community?{message:p.rows[0].message,count:p.rows[0].limit}:undefined,
   recipients:community?[]:p.rows.map(r=>({id:r.id,message:r.message,time:r.unlock?{seconds:r.unlock}:undefined}))} as GiftOrder
  const current=await build(owner,o,p)
  if(current.callData!==p.callData||p.walletId!==current.walletId||p.sender!==current.sender||
    current.rows.some((r,i)=>r.beneficiary!==p.rows[i].beneficiary))fail()
  return p
 }
 async function reserve(owner:string,id:string){
  const result=await d.db.query(`WITH reserved AS (
   UPDATE ${table} SET state='pending' WHERE owner_id=$1 AND escrow=$2 AND id=$3
   AND state='reviewed' AND (plan->>'deadline')::bigint>$4 RETURNING plan)
   INSERT INTO pocket_base_code_refunds(escrow,pool,expiry,due)
   SELECT $2,r->>'pool',(r->>'expiry')::bigint,(r->>'expiry')::bigint
   FROM reserved CROSS JOIN LATERAL jsonb_array_elements(plan->'rows') AS r RETURNING pool`,[owner,escrow,id,now()])
  if(!result.rows.length)fail()
 }
 async function funded(pool:string){
  if(!/^0x[0-9a-f]{64}$/.test(pool))return null
  const result=await d.db.query(`SELECT owner_id,plan FROM ${table}
    WHERE escrow=$1 AND state='pending' AND (plan->'rows') @> $2::jsonb LIMIT 1`,[escrow,JSON.stringify([{pool}])])
  if(!result.rows.length)return null
  const plan:Plan=result.rows[0].plan
  const row=plan.rows.find(r=>r.pool===pool)
  const chain=await d.finalized(pool)
  if(!row||!chain||getAddress(chain.sender)!==plan.sender||getAddress(chain.asset)!==plan.asset||
     getAddress(chain.recipient)!==row.recipient||chain.units!==BigInt(plan.units)||chain.unlockAt!==row.unlock||
     chain.expiry!==row.expiry||!Number.isSafeInteger(chain.remaining)||chain.remaining<0||chain.remaining>row.limit||
     !Number.isSafeInteger(chain.claimed)||chain.claimed<0||chain.claimed+chain.remaining>row.limit||
     (chain.remaining>0&&chain.claimed+chain.remaining!==row.limit))return null
  const gift={asset:plan.asset,units:chain.units,owner:result.rows[0].owner_id as string,sender:plan.sender,recipient:row.recipient,
   recipientId:row.id,limit:row.limit,claimedCount:chain.claimed,beneficiary:row.beneficiary,unlockAt:row.unlock,expiry:row.expiry,remaining:chain.remaining,
   symbol:plan.symbol,quantity:plan.quantity,message:row.message}
  if(!row.beneficiary&&chain.claimed===row.limit)await notices.complete(pool,gift)
  return gift
 }
 async function status(owner:string,id:string){
  // Compete atomically with beforeIssue. A late request cannot reserve a retired review.
  await d.db.query(`UPDATE ${table} SET state='retired' WHERE owner_id=$1 AND escrow=$2 AND id=$3 AND state='reviewed'`,[owner,escrow,id])
  const {plan,state}=await read(owner,id)
  if(state==='retired')return {status:'expired'}
  const records=[]
  for(const r of plan.rows){
   const gift=await funded(r.pool)
   if(!gift){
    if(!records.length&&now()>=plan.deadline&&await d.absentAtFinality(escrow,plan.rows.map(r=>r.pool),plan.deadline)===true){
     await d.db.query(`UPDATE ${table} SET state='retired' WHERE owner_id=$1 AND escrow=$2 AND id=$3 AND state='pending'`,[owner,escrow,id])
     return {status:'expired'}
    }
    return {status:'pending'}
   }
   records.push({pool:r.pool,id:r.beneficiary?r.id:'',limit:r.limit,unlock:r.unlock,expiry:r.expiry,
    symbol:plan.symbol,quantity:plan.quantity,claimedCount:gift.claimedCount})
  }
  await d.db.query(`UPDATE ${table} SET funding_verified=true WHERE owner_id=$1 AND escrow=$2 AND id=$3
    AND state='pending' AND NOT funding_verified`,[owner,escrow,id])
  return {status:'confirmed',records}
 }
 async function progress(owner:string,pool:string){
  if(!/^0x[0-9a-f]{64}$/.test(pool))fail()
  const result=await d.db.query(`SELECT 1 FROM ${table} WHERE owner_id=$1 AND escrow=$2 AND state='pending'
   AND (plan->'rows') @> $3::jsonb LIMIT 1`,[owner,escrow,JSON.stringify([{pool}])])
  if(!result.rows.length)fail()
  const gift=await funded(pool)
  if(!gift)throw new GiftError(409,'Gift details unavailable.')
  return {claimedCount:gift.claimedCount,limit:gift.limit,remaining:gift.remaining,expired:now()>=gift.expiry}
 }
 async function returnable(owner:string,pool:string){
  if(!/^0x[0-9a-f]{64}$/.test(pool))throw new GiftError(400,'Choose an expired gift.')
  const gift=await funded(pool)
  if(!gift||gift.owner!==owner||gift.expiry>now()||gift.remaining<=0)throw new GiftError(409,'No shares to return.')
  return gift
 }
 // A single conditional update leases work across devices and workers.
 // Only reserved plans qualify. Never retire a review while the user is approving.
 async function takeRecovery(owner?:string){
  const at=now()
  const result=await d.db.query(`WITH due AS (
    SELECT id FROM ${table} WHERE escrow=$1 AND state='pending' AND recovery_due<=$2
      AND ($3::text IS NULL OR owner_id=$3)
    ORDER BY recovery_due,id LIMIT $4 FOR UPDATE SKIP LOCKED
   )
   UPDATE ${table} AS p SET recovery_checks=LEAST(8,p.recovery_checks+1),
    recovery_due=$2+LEAST(1800,30*(1<<LEAST(p.recovery_checks,6)))
   FROM due WHERE p.id=due.id AND p.escrow=$1 AND p.state='pending' AND p.recovery_due<=$2
    RETURNING p.owner_id,p.id`,[escrow,at,owner??null,owner?1:6])
  return result.rows.map(r=>({owner:String(r.owner_id),id:String(r.id)}))
 }
 async function finishRecovery(owner:string,id:string){
  await d.db.query(`UPDATE ${table} SET recovery_due=NULL,recovered_at=$4
    WHERE owner_id=$1 AND escrow=$2 AND id=$3 AND state='pending'
    AND funding_verified AND recovery_due IS NOT NULL`,[owner,escrow,id,now()])
 }
 async function history(owner:string){
  if(!owner)fail()
  const pending=await d.db.query(`SELECT 1 FROM ${table} WHERE owner_id=$1 AND escrow=$2
    AND state='pending' AND recovery_due IS NOT NULL LIMIT 1`,[owner,escrow])
  const result=await d.db.query(`SELECT plan,funding_verified FROM ${table} WHERE owner_id=$1 AND escrow=$2 AND state='pending'
    ORDER BY recovered_at DESC NULLS LAST,(plan->>'deadline')::bigint DESC,id DESC LIMIT 25`,[owner,escrow])
  const entries=result.rows.flatMap(({plan,funding_verified}:{plan:Plan;funding_verified:boolean})=>plan.rows.map(r=>({
    closed:funding_verified&&r.expiry<=now(),
    pool:r.pool,id:r.beneficiary?r.id:'',limit:r.limit,unlock:r.unlock,expiry:r.expiry,
    symbol:plan.symbol,quantity:plan.quantity
  })))
  return {entries,pendingFunding:pending.rows.length>0,claimDays:d.claimDays,maxRecipients:d.maxRecipients}
 }
 return {returnable,takeRecovery,finishRecovery,trackClaim,received,review,validate,reserve,funded,status,progress,notices,history,absent:(pool:string,expiry:number)=>d.absentAtFinality(escrow,[pool],expiry)}

}
