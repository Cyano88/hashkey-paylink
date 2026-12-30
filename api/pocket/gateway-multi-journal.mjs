import {expiredBeforeDispatch} from './gateway-dispatch.mjs'
import {createHash,randomUUID} from 'node:crypto'
import {scanSolana,solanaDelivery} from './gateway-solana-delivery.mjs'
import {deliveryBatch,serviceBatch} from './gateway-delivery.mjs'

// Only the existing authenticated Bills pilot may vend before finality by default.
export function earlyServiceReceipt(owner,payment){
 const mode=process.env.POCKET_SERVICE_FAST_RECEIPTS
 if(mode==='true')return /^service:(bill|esim):/.test(payment)
 return mode===undefined && payment.startsWith('service:bill:') && !!owner &&
  createHash('sha256').update(owner).digest('hex')===process.env.POCKET_SERVICE_CASH_OWNER_SHA256
}

// Only a matching, single-intent Circle response can price a cash transfer receipt.
export function withdrawalFee(proof,fees){
 const r=proof?.sendReceipt
 if(!(r?.ownWallet===true||r?.externalSend===true)||r.credit!==proof.units)return
 return singleIntentFee(proof,fees,r.maxDebit)
}
function singleIntentFee(proof,fees,maxDebit){
 const part=fees?.perIntent?.[0]
 if(fees?.token!=='USDC'||!Array.isArray(fees.perIntent)||fees.perIntent.length!==1||
    part?.domain!==proof.domain||typeof part?.transferSpecHash!=='string'||part.transferSpecHash.toLowerCase()!==proof.hash||
    typeof fees.total!=='string'||!/^\d{1,18}(?:\.\d{1,6})?$/.test(fees.total))return
 const [whole,fraction='']=fees.total.split('.')
 const units=BigInt(whole+fraction.padEnd(6,'0'))
 if(BigInt(proof.units)+units<=BigInt(maxDebit))return String(units)
}

function serviceBatchFee(proofs,fees){
 if(!Array.isArray(fees?.perIntent)||fees.perIntent.length!==proofs.length||
  !proofs.every((p,i)=>fees.perIntent[i]?.domain===p.domain&&fees.perIntent[i]?.transferSpecHash?.toLowerCase()===p.hash))return
 const units=String(proofs.reduce((sum,p)=>sum+BigInt(p.units),0n))
 return singleIntentFee({...proofs[0],units},{...fees,perIntent:[fees.perIntent[0]]},proofs[0].serviceMaxDebit)
}

// Auto-commit pool only. Never store signatures, PIN tokens or replayable requests.
export function multiJournal(query,notify){
 let ready,bankMigration
 async function sql(text,args=[]){
  ready??=query(`CREATE TABLE IF NOT EXISTS pocket_gateway_multi_v1 (
   payment text PRIMARY KEY, owner text NOT NULL, claim uuid UNIQUE NOT NULL,
   active_owner text UNIQUE, base_lock text UNIQUE, arc_lock text UNIQUE, sol_lock text UNIQUE,
   expires timestamptz, dispatched timestamptz, proofs jsonb, total bigint,
   due timestamptz, attempts integer NOT NULL DEFAULT 0, transactions jsonb,
   CHECK ((transactions IS NULL AND active_owner IS NOT NULL AND active_owner=owner AND base_lock IS NOT NULL)
      OR (transactions IS NOT NULL AND active_owner IS NULL AND dispatched IS NOT NULL)),
   CHECK ((dispatched IS NULL AND expires IS NOT NULL AND proofs IS NULL) OR
      (dispatched IS NOT NULL AND expires IS NULL AND proofs IS NOT NULL AND total IS NOT NULL AND total BETWEEN 1 AND 9007199254740991))
  )`).catch(e=>{ready=undefined;throw e})
  await ready
  return (await query(text,args)).rows
 }
 async function lookup(owner,payment){
  const [row]=await sql('SELECT owner,due,transactions,attempts,dispatched,proofs->0->\'sendReceipt\' AS receipt,proofs->0->>\'bankRevision\' AS revision FROM pocket_gateway_multi_v1 WHERE payment=$1 AND (dispatched IS NOT NULL OR expires>now())',[payment])
  if(!row)return null
  if(row.owner!==owner)throw Error('Payment mismatch')
  if(payment.startsWith('cash-send:')&&row.dispatched){
   const cashReceipt=row.receipt?.ownWallet===true||row.receipt?.externalSend===true
   const retryMs=cashReceipt&&!row.transactions&&row.due?new Date(row.due).getTime()-Date.now():0
   return {state:row.transactions?'funded':'checking',transactions:row.transactions,receipt:row.receipt,
    ...(cashReceipt?{dispatchedAt:new Date(row.dispatched).getTime()}:{}),
    ...(retryMs>0&&retryMs<=10000?{retryMs}:{}),
    fast:!row.transactions&&row.attempts<4&&row.due&&new Date(row.due).getTime()<=Date.now()}
  }
  if(row.due&&row.transactions)return {state:'checking',delivered:true,transactions:row.transactions,revision:row.revision}
  return row.transactions?{state:'funded',transactions:row.transactions,...(row.revision?{revision:row.revision}:{}),next:'refresh-payment-review'}:{state:'checking'}
 }
 // Only expose a dispatched bank proof to the internal settlement reader.
 async function bankProof(owner,payment){
  if(!payment.startsWith('bank-direct:'))throw Error('Invalid payment')
  const [row]=await sql("SELECT proofs, (dispatched BETWEEN now()-interval '16 seconds' AND now()-interval '4 seconds') AS recent FROM pocket_gateway_multi_v1 WHERE owner=$1 AND payment=$2 AND dispatched IS NOT NULL AND transactions IS NULL",[owner,payment])
  return row?.proofs?.length===1?{...row.proofs[0],recent:row.recent===true}:null
 }
 // A verified payout may free the spending slot before Base finality.
 // transactions + due means observed only. lookup stays checking until drain
 // verifies the same mint. Keep the payment key and proofs for replay protection.
 async function bankDelivered(owner,payment,hash,revision,tx){
  if(!payment.startsWith('bank-direct:')||!revision||!/^0x[a-f0-9]{64}$/.test(tx))throw Error('Invalid settlement')
  const rows=await sql(`UPDATE pocket_gateway_multi_v1
   SET transactions=$5::jsonb,active_owner=NULL,base_lock=NULL,arc_lock=NULL,sol_lock=NULL,
       attempts=attempts+1,due=now()+interval '15 minutes'
   WHERE owner=$1 AND payment=$2 AND active_owner=$1 AND dispatched IS NOT NULL
    AND transactions IS NULL AND jsonb_array_length(proofs)=1
    AND proofs->0->>'hash'=$3 AND proofs->0->>'bankRevision'=$4 RETURNING claim`,
   [owner,payment,hash,revision,JSON.stringify([tx])])
  if(rows.length)return
  const [saved]=await sql(`SELECT transactions FROM pocket_gateway_multi_v1 WHERE owner=$1 AND payment=$2
   AND proofs->0->>'hash'=$3 AND proofs->0->>'bankRevision'=$4`,[owner,payment,hash,revision])
  if(saved?.transactions?.length!==1||saved.transactions[0]!==tx)throw Error('Settlement mismatch')
 }
 async function start({owner,payment,sources,review,submit}){
  if(payment.startsWith('bank-direct:'))await prepareBankJournal()
  const key=d=>sources.find(s=>s.domain===d)?.depositor??null
  const claim=randomUUID()
  await sql('DELETE FROM pocket_gateway_multi_v1 WHERE dispatched IS NULL AND expires<=now()')
  const inserted=await sql(`INSERT INTO pocket_gateway_multi_v1
   (payment,owner,claim,active_owner,base_lock,arc_lock,sol_lock,expires)
   VALUES ($1,$2,$3,$2,$4,$5,$6,now()+interval '60 seconds') ON CONFLICT DO NOTHING RETURNING claim`,
   [payment,owner,claim,key(6),key(26),key(5)])
  if(!inserted.length)return await lookup(owner,payment)??{state:'busy'}
  let cashProof,serviceProof
  try{
   const {proofs,total,expiresAt}=await review()
   if(payment.startsWith('service:')&&serviceBatch(proofs))serviceProof=proofs
   if(payment.startsWith('cash-send:')&&proofs.length===1&&proofs[0].sendReceipt)cashProof=proofs[0]
   const marked=await sql(`UPDATE pocket_gateway_multi_v1 SET dispatched=now(),due=now(),expires=NULL,proofs=$2,total=$3
    WHERE claim=$1 AND dispatched IS NULL AND expires>now() AND to_timestamp($4::double precision/1000)>clock_timestamp() RETURNING claim`,
    [claim,JSON.stringify(proofs),total,expiresAt])
   if(!marked.length)throw Error('Review expired')
  }catch(error){
   const removed=await sql('DELETE FROM pocket_gateway_multi_v1 WHERE claim=$1 AND dispatched IS NULL RETURNING claim',[claim])
   if(payment.startsWith('cash-send:')&&removed.length===1){
    throw Object.assign(new Error('Cash send not submitted'),{unsubmittedPayment:payment,reason:error?.message==='cash-fee-changed'?'fee':'review'})
   }
   throw error
  }
  // Even an interrupted or ambiguous dispatch must never be automatically replayed.
  let fees
  try{fees=await submit()}catch{return {state:'checking',needsReview:true}}
  if(fees===expiredBeforeDispatch&&(payment.startsWith('cash-send:')||payment.startsWith('service:'))){
   // Only this claim's submitter knows the HTTP call was never made.
   const removed=await sql('DELETE FROM pocket_gateway_multi_v1 WHERE claim=$1 AND active_owner=$2 AND payment=$3 AND transactions IS NULL RETURNING claim',[claim,owner,payment])
   if(removed.length===1)throw Object.assign(new Error('Cash send not submitted'),{unsubmittedPayment:payment,reason:'review'})
   return {state:'checking',needsReview:true}
  }
  if(serviceProof)try{
   const fee=serviceBatchFee(serviceProof,fees)
   if(fee!==undefined)await sql("UPDATE pocket_gateway_multi_v1 SET proofs=jsonb_set(proofs,'{0,serviceFee}',to_jsonb($2::text)) WHERE claim=$1 AND dispatched IS NOT NULL AND proofs->0->>'hash'=$3",[claim,fee,serviceProof[0].hash])
  }catch{console.warn('[gateway] service fee unavailable')}
  if(cashProof)try{
   const fee=withdrawalFee(cashProof,fees)
   if(fee!==undefined)await sql(`UPDATE pocket_gateway_multi_v1 SET proofs=jsonb_set(proofs,'{0,sendReceipt,actualFee}',to_jsonb($2::text))
    WHERE claim=$1 AND dispatched IS NOT NULL AND proofs->0->>'hash'=$3`,[claim,fee,cashProof.hash])
  }catch{console.warn('[gateway] withdrawal fee unavailable')}
  return {state:'checking'}
 }
 async function drain(base,arc,solana=solanaDelivery,target){
  // User status reads and scheduled recovery share the same database lease.
  const fastServices=target?earlyServiceReceipt(target.owner,target.payment):false
  const filter=target?"AND owner=$1 AND payment=$2 AND (payment LIKE 'cash-send:%' OR ($3::boolean AND payment LIKE 'service:%')) AND dispatched>now()-interval '45 seconds' AND transactions IS NULL AND attempts<4":""

  const jobs=await sql(`UPDATE pocket_gateway_multi_v1 SET attempts=attempts+1,
   due=CASE WHEN transactions IS NULL THEN now()+interval '90 seconds'
    WHEN proofs->0->>'serviceObserved'='true' AND dispatched>now()-interval '30 minutes' THEN now()+interval '2 minutes'
    ELSE now()+least(60,5*greatest(1,attempts))*interval '1 minute' END
   WHERE claim IN (SELECT claim FROM pocket_gateway_multi_v1 WHERE due<=now() ${filter}
    ORDER BY (transactions IS NOT NULL),due LIMIT 3 FOR UPDATE SKIP LOCKED)
   RETURNING claim,owner,payment,proofs,total,attempts,transactions,dispatched<now()-interval '15 minutes' AS overdue`,target?[target.owner,target.payment,fastServices]:[])
  const counts={funded:0,deferred:0,overdue:0}
  const scanBase=deliveryBatch(base),scanArc=arc&&deliveryBatch(arc)
  for(const job of jobs){
   try{
    const network=job.proofs[0]?.destinationDomain
    const receipt=job.proofs[0]?.sendReceipt
    const cash=job.payment.startsWith('cash-send:')&&job.proofs.length===1&&(receipt?.ownWallet===true||receipt?.externalSend===true)
    const service=earlyServiceReceipt(job.owner,job.payment)&&serviceBatch(job.proofs)
    const early=(cash||service)&&!job.transactions&&!job.overdue
    const scan=network===5?(rows,total)=>scanSolana(rows,total,solana,early):network===26?scanArc:scanBase
    if(!scan)throw Error('Missing destination client')
    let result
    try{result=await scan(job.proofs,String(job.total),job.transactions,early)}
    catch(error){
     if(!early)throw error
     // A failed read is inconclusive. Release the scan lease on the normal
     // bounded schedule without moving the cursor or replaying the payment.
     result={state:'checking',cursors:{}}
    }
    if(job.transactions){
     if(result.state==='funded'&&result.transactions.length===1&&result.transactions[0]===job.transactions[0]){
      const changed=await sql(`UPDATE pocket_gateway_multi_v1 SET due=NULL
        WHERE claim=$1 AND attempts=$2 AND transactions=$3::jsonb AND due IS NOT NULL RETURNING claim`,
        [job.claim,job.attempts,JSON.stringify(result.transactions)])
      counts.funded+=changed.length
     }else counts.overdue++
     continue
    }
    if(result.state==='funded'){
     const changed=await sql(`UPDATE pocket_gateway_multi_v1 SET transactions=$3,
       proofs=CASE WHEN $6::boolean THEN jsonb_set(proofs,'{0,serviceObserved}','true'::jsonb) ELSE proofs END,
       due=CASE WHEN $4::boolean THEN now()+CASE WHEN $5::boolean THEN interval '15 minutes' ELSE interval '1 minute' END ELSE NULL END,
      active_owner=NULL,base_lock=NULL,arc_lock=NULL,sol_lock=NULL
      WHERE claim=$1 AND attempts=$2 AND transactions IS NULL RETURNING claim,owner,payment`,
      [job.claim,job.attempts,JSON.stringify(result.transactions),early,(network??6)===6,early&&service])
     if(changed[0]?.payment?.startsWith('cash-send:'))notify?.(changed[0].owner,changed[0].payment)
     counts.funded+=changed.length
     continue
    }
    const proofs=job.proofs.map(p=>({...p,cursor:result.cursors[p.hash]??p.cursor}))
    const [scheduled]=await sql(`UPDATE pocket_gateway_multi_v1 SET proofs=CASE WHEN proofs->0->'sendReceipt' ? 'actualFee'
     THEN jsonb_set($3::jsonb,'{0,sendReceipt}',proofs->0->'sendReceipt')
     WHEN proofs->0 ? 'serviceFee' THEN jsonb_set($3::jsonb,'{0,serviceFee}',proofs->0->'serviceFee') ELSE $3::jsonb END,due=now()+CASE
     WHEN (payment LIKE 'cash-send:%' OR ($4::boolean AND payment LIKE 'service:%')) AND attempts<4 AND dispatched>now()-interval '45 seconds'
     THEN CASE WHEN $4::boolean THEN
       CASE attempts WHEN 1 THEN interval '2 seconds'
        WHEN 2 THEN CASE WHEN $5::boolean THEN interval '1 second' ELSE interval '2500 milliseconds' END
        ELSE interval '3500 milliseconds' END
       ELSE CASE attempts WHEN 1 THEN interval '2 seconds' WHEN 2 THEN interval '4 seconds' ELSE interval '7 seconds' END END
     ELSE interval '30 seconds' END
     WHERE claim=$1 AND attempts=$2 AND transactions IS NULL RETURNING due`,[job.claim,job.attempts,JSON.stringify(proofs),early,receipt?.externalSend===true&&(network??6)===6])
    if(target&&early&&scheduled){
     const delay=new Date(scheduled.due).getTime()-Date.now()
     if(delay>0&&delay<=10000)counts.retryMs=delay
    }
   }catch{counts.deferred++}
   if(job.overdue)counts.overdue++
  }
  return counts
 }
 async function activeSend(owner){
  const [row]=await sql("SELECT payment FROM pocket_gateway_multi_v1 WHERE active_owner=$1 AND payment LIKE 'cash-send:%' AND (dispatched IS NOT NULL OR expires>now())",[owner])
  return row?.payment
 }
 // The retired pilot index made an owner unique forever. The primary key
 // and unique active_owner and source locks continue to serialize payments.
 async function prepareBankJournal(){
  bankMigration??=sql('DROP INDEX IF EXISTS pocket_bank_gateway_pilot_once').catch(error=>{bankMigration=undefined;throw error})
  await bankMigration
 }
 async function bankUsed(owner){
  await prepareBankJournal()
  const rows=await sql("SELECT payment FROM pocket_gateway_multi_v1 WHERE active_owner=$1 AND payment LIKE 'bank-direct:%' AND (dispatched IS NOT NULL OR expires>now()) LIMIT 1",[owner])
  return !!rows.length
 }
 // Gifts persist proof and recovery in the Arc store. Only reserve the shared spending slot here.
 async function withArcGiftSource(owner,address,run){
  if(!owner||!/^0x[0-9a-f]{40}$/.test(address))throw Error('Invalid Arc source')
  const claim=randomUUID(),payment='arc-gift:'+claim
  await sql('DELETE FROM pocket_gateway_multi_v1 WHERE dispatched IS NULL AND expires<=now()')
  const rows=await sql(`INSERT INTO pocket_gateway_multi_v1
    (payment,owner,claim,active_owner,base_lock,arc_lock,expires)
    VALUES ($1,$2,$3,$2,$1,$4,now()+interval '60 seconds') ON CONFLICT DO NOTHING RETURNING claim`,
    [payment,owner,claim,address])
  if(!rows.length)throw Error('Cash source busy')
  try{return await run()}finally{
   await sql('DELETE FROM pocket_gateway_multi_v1 WHERE claim=$1 AND payment=$2 AND dispatched IS NULL',[claim,payment])
  }
 }
 return {lookup,start,drain,activeSend,bankUsed,bankProof,bankDelivered,withArcGiftSource}
}
