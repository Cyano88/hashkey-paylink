import {installStockGiftNotices} from './base-stock-notices.js'
import {createBaseGiftChallenge} from './base-stock-circle.js'
import {planBaseStockGift} from './base-stock-funding.js'
import {Interface,keccak256,ZeroAddress} from 'ethers'
import {baseReleaseRuntime} from './base-release-runtime.js'
import {BaseFundingConflict,connectBaseReleases,reconcileBaseFunding} from './base-stock-releases.js'

type DB=Parameters<typeof connectBaseReleases>[0]
type Settings=Parameters<typeof baseReleaseRuntime>[0]
type Intent=Parameters<typeof planBaseStockGift>[0]
type Plan=ReturnType<typeof planBaseStockGift>
type Approval={intent:Intent;plan:Plan;expiresAt:number}
export type BaseGiftConfig=Settings & {
 // Read only a Pocket-approved, immutable review from the authenticated owner's store.
 approved:(owner:string,attempt:string)=>Promise<Approval|null>
 snapshot:(intent:Intent)=>Promise<Parameters<typeof planBaseStockGift>[2]>
 simulate:Parameters<typeof createBaseGiftChallenge>[4]
 // Server-side Circle transaction lookup, including recovery by idempotent reference.
 lookup:(ref:{refId:string;challengeId:string|null;walletId:string;sender:string})=>Promise<
  {status:'pending'|'cancelled'}|{status:'submitted';hash:string}>
}
type Authorize=(owner:string,attempt:string,userToken:string)=>Promise<{giftId:string;challengeId:string}>

const table='pocket_base_stock_funding'
const equal=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
function encode(intent:Intent,plan:Plan){
 const {sender,recipient,asset,units,unlockAt,salt,multiplier,walletId,ownerId,attemptId}=intent
 return JSON.stringify({deadline:intent.deadline,sender,recipient,asset,units:String(units),unlockAt,salt,multiplier:String(multiplier),
  walletId,ownerId,attemptId,recipientId:intent.recipientId,beneficiary:intent.beneficiary,message:intent.message,instant:intent.instant,id:plan.id,total:String(plan.total),fee:String(plan.fee),callData:plan.callData})
}

// Called once by the server composition root when the deployment, payer and approval store are ready.
export async function startBaseStockGifts(db:DB,config:BaseGiftConfig,issue=createBaseGiftChallenge){
 for(const fn of [config.approved,config.snapshot,config.simulate,config.lookup,config.eligibility,
     ...(config.recipientOnly?[]:[config.prepareRelease,config.restoreRelease]),config.claimHash]){
  if(typeof fn!=='function')throw Error('Base gift dependency unavailable')
 }
 const runtime=baseReleaseRuntime(config)
 const escrow=config.deployment.escrow.toLowerCase()
 await db.query(`CREATE TABLE IF NOT EXISTS ${table}(
  attempt text PRIMARY KEY, escrow text NOT NULL, gift text NOT NULL, review text NOT NULL,
  challenge text, tx text, state text NOT NULL DEFAULT 'pending', due bigint, checks integer NOT NULL DEFAULT 0,
  UNIQUE(escrow,gift))`)
 await db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS issuing_until bigint NOT NULL DEFAULT 0`)
 await db.query(`CREATE INDEX IF NOT EXISTS pocket_base_stock_funding_due ON ${table}(escrow,due) WHERE due IS NOT NULL`)
 await db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS consecutive_errors integer NOT NULL DEFAULT 0`)
 await db.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS revealed_shares text`)
 await db.query(`CREATE INDEX IF NOT EXISTS pocket_base_stock_inbox ON ${table}(escrow, (review::jsonb->>'beneficiary')) WHERE state='queued'`)
 await installStockGiftNotices(db)
 async function stage({intent,plan,expiresAt}:Approval){
  const stored=await db.query(`INSERT INTO ${table}(attempt,escrow,gift,review,state,issuing_until)
   VALUES($1,$2,$3,$4,'reviewed',$5) ON CONFLICT(attempt) DO UPDATE SET review=excluded.review
   WHERE ${table}.state='reviewed' AND ${table}.review=excluded.review AND ${table}.escrow=excluded.escrow
   AND ${table}.issuing_until=excluded.issuing_until RETURNING attempt`,
   [intent.attemptId,escrow,plan.id,encode(intent,plan),expiresAt])
  if(!stored.rows.length)throw Error('Check existing gift')
 }
 async function createApproval(owner:string,attempt:string,userToken:string){
  if(!owner||!userToken?.trim()||userToken.length>8000||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(attempt))throw Error('Invalid approval')
  const review=await config.approved(owner,attempt)
  if(!review||!owner||review.intent.ownerId!==owner||review.intent.attemptId!==attempt||
     !Number.isSafeInteger(review.expiresAt)||review.expiresAt<=Date.now()/1000)throw Error('Review expired')
  const {intent}=review
  const snapshot=await config.snapshot(intent)
  const plan=planBaseStockGift(intent,config.deployment,snapshot)
  const saved=encode(intent,plan)
  if(saved!==encode(intent,review.plan)||snapshot.chainId!==8453)throw Error('Review changed')
  const live=await runtime.verifyDeployment()
  if(!equal(live.codeHash,config.deployment.codeHash)||!equal(live.treasury,config.deployment.treasury)||
    review.expiresAt<=Date.now()/1000)throw Error('Base gift review unavailable')
  // Only a previously staged immutable review may be claimed. Recovery competes for the same row.
  const result=await db.query(`SELECT challenge FROM ${table} WHERE attempt=$1 AND escrow=$2 AND gift=$3
   AND review=$4 AND issuing_until=$5 AND tx IS NULL
   AND (state='reviewed' OR (state='pending' AND challenge IS NOT NULL))`,
   [attempt,escrow,plan.id,saved,review.expiresAt])
  if(!result.rows.length)throw Error('Check existing gift')
  if(result.rows[0].challenge)return {giftId:plan.id,challengeId:result.rows[0].challenge}
  async function current(){
   const fresh=await config.approved(owner,attempt)
   if(!fresh||fresh.expiresAt!==review!.expiresAt||encode(fresh.intent,fresh.plan)!==saved||
      fresh.expiresAt<=Date.now()/1000)throw Error('Review expired')
  }
  async function claim(){
   await current()
   const claimed=await db.query(`UPDATE ${table} SET state='pending',due=$4
    WHERE attempt=$1 AND escrow=$2 AND review=$3 AND state='reviewed' AND challenge IS NULL
    AND tx IS NULL AND issuing_until>extract(epoch from clock_timestamp()) RETURNING attempt`,
    [attempt,escrow,saved,Math.floor(Date.now()/1000)+30])
   if(!claimed.rows.length)throw Error('Check existing gift')
  }
  const approval=await issue(intent,config.deployment,snapshot,userToken,config.simulate,claim)
  if(!approval.challengeId||approval.giftId!==plan.id)throw Error('Check existing gift')
  const linked=await db.query(`UPDATE ${table} SET challenge=$2 WHERE attempt=$1 AND state='pending'
   AND (challenge IS NULL OR challenge=$2)`,[attempt,approval.challengeId])
  if(linked.rowCount!==1)throw Error('Check existing gift')
  return {giftId:plan.id,challengeId:approval.challengeId}
 }
 async function drain(client:DB){
  const now=Math.floor(Date.now()/1000)
  const pending=await client.query(`SELECT attempt,review,challenge,tx,checks,consecutive_errors FROM ${table}
   WHERE escrow=$1 AND due<=$2 AND state='pending' ORDER BY due,attempt LIMIT 12`,[escrow,now])
  let failures=0
  async function check(row:typeof pending.rows[number]){
   const {attempt,challenge}=row
   async function healthyPending(){
    if(Number(row.consecutive_errors)>0)await client.query(`UPDATE ${table} SET consecutive_errors=0
     WHERE attempt=$1 AND state='pending' AND checks=$2`,[attempt,Number(row.checks)+1])
   }
   async function bounded<T>(work:Promise<T>){
    let timer:ReturnType<typeof setTimeout>|undefined
    try{return await Promise.race([work,new Promise<never>((_,reject)=>{
     timer=setTimeout(()=>reject(Error('Funding lookup deferred')),15000)
    })])}finally{clearTimeout(timer)}
   }
   try{
    const claimed=await client.query(`UPDATE ${table} SET checks=checks+1,due=$2
     WHERE attempt=$1 AND due<=$3 AND state='pending'`,
     [attempt,now+Math.min(1800,30*2**Math.min(6,Math.floor(row.checks/4))),now])
    if(claimed.rowCount!==1)return
    const r=JSON.parse(row.review)
    const intent:Intent={...r,units:BigInt(r.units),multiplier:BigInt(r.multiplier)}
    const plan:Plan={id:r.id,fee:BigInt(r.fee),total:BigInt(r.total),callData:r.callData}
    let hash=row.tx
    let finalizedGift=false
    {
     // Only the new, deadline-bound fund call can be retired on finalized absence.
     if(Number.isSafeInteger(r.deadline)&&now>=r.deadline){
      const provider=config.provider
      const block=await bounded(provider.getBlock('finalized'))
      if(block?.hash&&block.timestamp>=r.deadline){
       const abi=new Interface(['function gifts(bytes32) view returns(address,uint64,bool,address,address,uint256)'])
       const blockTag=block.number
       if((await bounded(provider.getNetwork())).chainId!==8453n||
          keccak256(await bounded(provider.getCode(escrow,blockTag)))!==config.deployment.codeHash.toLowerCase())throw Error('Wrong escrow')
       const data=await bounded(provider.call({to:escrow,data:abi.encodeFunctionData('gifts',[plan.id]),blockTag}))
       const [sender]=abi.decodeFunctionResult('gifts',data)
       if((await bounded(provider.getBlock(blockTag)))?.hash!==block.hash)throw Error('Base finality changed')
       finalizedGift=sender!==ZeroAddress
       if(!finalizedGift){
        await client.query(`UPDATE ${table} SET state='not_submitted',due=NULL
         WHERE attempt=$1 AND escrow=$2 AND state='pending' AND tx IS NOT DISTINCT FROM $4 AND checks=$3`,[attempt,escrow,Number(row.checks)+1,hash])
        return
       }
      }
     }
    }
    if(!hash){
     const found=await bounded(config.lookup({refId:'stock-gift:'+attempt,challengeId:challenge,walletId:r.walletId,sender:r.sender}))
     if(found.status==='cancelled'&&!finalizedGift){
      await client.query(`UPDATE ${table} SET state='cancelled',due=null WHERE attempt=$1 AND tx IS NULL
       AND challenge IS NOT DISTINCT FROM $2`,[attempt,challenge])
      return
     }
     if(found.status!=='submitted')return await healthyPending()
     if(!/^0x[0-9a-f]{64}$/i.test(found.hash)||BigInt(found.hash)===0n)throw Error('Invalid funding operation')
     hash=found.hash.toLowerCase()
     const recorded=await client.query(`UPDATE ${table} SET tx=$2 WHERE attempt=$1 AND tx IS NULL
      AND state='pending' AND challenge IS NOT DISTINCT FROM $3`,[attempt,hash,challenge])
     if(recorded.rowCount!==1)return
    }
    // Time out external reads only. A late result must never perform an unowned database write.
    const provider=config.provider
    const outcome=await reconcileBaseFunding(client,{...runtime,verifyDeployment:()=>bounded(runtime.verifyDeployment())},{
     getNetwork:()=>bounded(provider.getNetwork()),
     getBlock:(tag,include)=>bounded(provider.getBlock(tag,include)),
     getTransactionReceipt:tx=>bounded(provider.getTransactionReceipt(tx))
    },intent,plan,hash)
    if(outcome==='pending')return await healthyPending()
    await client.query(`UPDATE ${table} SET state=$3,due=null,notice_step=CASE WHEN $3='queued' THEN 0 ELSE 3 END WHERE attempt=$1 AND tx=$2 AND state='pending'`,
     [attempt,hash,outcome==='reverted'?'reverted':'queued'])
   }catch(error){
    failures++
    // Normal pending observations drive backoff only. An evidence conflict is immediately terminal.
    await client.query(`UPDATE ${table} SET consecutive_errors=LEAST(1000,consecutive_errors+1),
     state=CASE WHEN $3 THEN 'review' ELSE state END,
     due=CASE WHEN $3 THEN null ELSE due END
     WHERE attempt=$1 AND state='pending' AND checks=$2`,
     [attempt,Number(row.checks)+1,error instanceof BaseFundingConflict])
   }
  }
  let cursor=0
  async function lane(){
   while(cursor<pending.rows.length){
    try{await check(pending.rows[cursor++])}catch{failures++}
   }
  }
  await Promise.all(Array.from({length:Math.min(4,pending.rows.length)},lane))
  if(failures)throw Error('Base funding deferred')
 }
 await connectBaseReleases(db,runtime,drain,config.recipientOnly===true)
 const pending=new Map<string,ReturnType<typeof createApproval>>()
 const authorize:Authorize=async(owner,attempt,userToken)=>{
  if(!owner||!userToken?.trim()||userToken.length>8000)throw Error('Invalid approval')
  const key=JSON.stringify([owner,attempt])
  const running=pending.get(key)
  if(running)return running
  const task=createApproval(owner,attempt,userToken)
  pending.set(key,task)
  try{return await task}finally{pending.delete(key)}
 }
 return {authorize,stage}
}
