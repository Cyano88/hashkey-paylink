import {queryDurablePostgres as query} from '../render-durable-store.js'
import {findRecentPersonalOrder,PaycrestRequestError,submitPersonalNairaOrder,readPaycrestOrderSnapshot,verifyPaycrestAccount} from '../paycrest-pos.js'
import {storedNairaPayer} from './kyc-v3.js'
import {requirePocketBasicKyc} from './kyc-level.js'
import {bindNairaPayer,closedWithoutPayment,instructions,matchingExpiry,personalOrder,verifyDelivery,type Intent} from './naira-funding.js'

type Order=ReturnType<typeof instructions>
type Row={intent:Intent;details:Order|null;state:string;proof:string|null;delivery:{amount:string;adjusted?:boolean;rate?:string}|null}
type Bank={institution:string;accountIdentifier:string}
type ReceiptReader={getChainId:()=>Promise<number>;getTransactionReceipt:(p:{hash:`0x${string}`})=>Promise<unknown>}

// Never store a request payload or a raw provider response in the journal.
export async function initializeNairaJournal(){
  await query(`CREATE TABLE IF NOT EXISTS pocket_personal_ngn_orders (
    reference text PRIMARY KEY, owner text NOT NULL, intent jsonb NOT NULL,
    provider_id text UNIQUE, details jsonb, proof text UNIQUE,
    state text NOT NULL CHECK(state IN ('creating','awaiting','ready_for_review','refunded','unpaid','completed')),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  )`)
  await query('ALTER TABLE pocket_personal_ngn_orders ADD COLUMN IF NOT EXISTS delivery jsonb')
  await query(`ALTER TABLE pocket_personal_ngn_orders
    ADD COLUMN IF NOT EXISTS paid_at timestamptz, ADD COLUMN IF NOT EXISTS batch jsonb,
    ADD COLUMN IF NOT EXISTS circle_id text UNIQUE, ADD COLUMN IF NOT EXISTS base_hash text UNIQUE,
    ADD COLUMN IF NOT EXISTS arc_hash text UNIQUE, ADD COLUMN IF NOT EXISTS next_check timestamptz,
    ADD COLUMN IF NOT EXISTS notified boolean NOT NULL DEFAULT false`)
  await query(`CREATE TABLE IF NOT EXISTS pocket_ngn_refund_bank(owner text PRIMARY KEY,verification text NOT NULL,protected jsonb NOT NULL)`)
  await query(`CREATE TABLE IF NOT EXISTS pocket_ngn_sponsor(id integer PRIMARY KEY CHECK(id=1),remaining bigint NOT NULL CHECK(remaining>=0))`)
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS pocket_personal_ngn_active_v2
    ON pocket_personal_ngn_orders(owner) WHERE state IN ('creating','awaiting','ready_for_review')`)
}

// Caller must authenticate owner, bind both Circle wallets and verify eligibility
// before constructing the intent. Ambiguous submission stays reserved for recovery.
export async function createPersonalOrder(i:Intent,bank:Bank){
  // Only server-verified evidence is accepted here, never request body fields.
  const identity=await requirePocketBasicKyc(i.owner)
  const evidence=await storedNairaPayer(i.owner,identity.reference||'')
  const payer=bindNairaPayer(i.owner,identity,evidence)
  const accountName=await verifyPaycrestAccount(bank)
  const payload=personalOrder(i,payer,{...bank,accountName})
  const reserved=await query(`INSERT INTO pocket_personal_ngn_orders(reference,owner,intent,state)
    VALUES($1,$2,$3,'creating') ON CONFLICT DO NOTHING RETURNING reference`,[i.reference,i.owner,{owner:i.owner,reference:i.reference,wallet:i.wallet,amountNgn:i.amountNgn,rate:i.rate,...(i.route?{route:i.route}:{})}])
  if(!reserved.rowCount)throw Error('Check your existing bank transfer.')
  const raw=await submitPersonalNairaOrder(payload).catch(async error=>{
    if(error instanceof PaycrestRequestError&&error.code==='NGN_DECLINED')
      await query("UPDATE pocket_personal_ngn_orders SET state='unpaid',updated_at=now() WHERE owner=$1 AND reference=$2 AND state='creating'",[i.owner,i.reference])
    throw error
  })
  return bindPersonalOrder(i.owner,i.reference,raw)
}

// Also usable after a timeout, given an authenticated provider snapshot.
export async function bindPersonalOrder(owner:string,reference:string,raw:unknown){
  const {rows:[row]}=await query<Row>(`SELECT intent FROM pocket_personal_ngn_orders
    WHERE owner=$1 AND reference=$2 AND state='creating'`,[owner,reference])
  if(!row)throw Error('Unknown bank transfer.')
  // A delayed creation callback can arrive after the account has expired.
  // Only release the reservation for a verified, terminal zero-payment response.
  const snapshot=raw as {reference?:string}
  if(snapshot?.reference===reference&&closedWithoutPayment(raw)){
    await query("UPDATE pocket_personal_ngn_orders SET state='unpaid',updated_at=now() WHERE owner=$1 AND reference=$2 AND state='creating'",[owner,reference])
    throw new PaycrestRequestError('Transfer expired.',422,'NGN_DECLINED')
  }
  const details=instructions(row.intent,raw)
  const saved=await query(`UPDATE pocket_personal_ngn_orders SET provider_id=$3,details=$4,state='awaiting',updated_at=now()
    WHERE owner=$1 AND reference=$2 AND state='creating' RETURNING reference`,[owner,reference,details.id,details])
  if(!saved.rowCount)throw Error('Reopen your bank transfer.')
  return details
}

export async function reconcilePersonalOrder(owner:string,reference:string,base:ReceiptReader){
  const {rows:[row]}=await query<Row>(`SELECT intent,details,state,proof,delivery FROM pocket_personal_ngn_orders
    WHERE owner=$1 AND reference=$2`,[owner,reference])
  if(!row)throw Error('Unknown bank transfer.')
  if(row.state==='ready_for_review'&&row.delivery){
    if(row.intent.route){
      void import('./naira-settlement.js').then(m=>m.settle(reference)).catch(()=>console.warn('[naira] settlement deferred'))
      return {state:'processing'}
    }
    const {rows:[deposit]}=await query("SELECT id,state FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND minimum_source=$2 AND state IN ('creating','approval','settling','completed')",[owner,'ngn:'+reference])
    if(deposit?.state==='completed'){
      await query("UPDATE pocket_personal_ngn_orders SET state='completed',updated_at=now() WHERE owner=$1 AND reference=$2 AND state='ready_for_review'",[owner,reference])
      return {state:'completed'}
    }
    return {state:row.state,...row.delivery,depositId:deposit?.id}
  }
  if(row.state!=='awaiting'||!row.details)return {state:row.state}
  const raw=await readPaycrestOrderSnapshot(row.details.id) as {id:string;status:string;reference:string;txHash:string;amountPaid?:string;statusDetail?:string;providerAccount?:{validUntil?:string}}
  if(raw.reference!==reference||raw.id!==row.details.id)throw Error('Order mismatch.')
  if(raw.status==='refunded'||closedWithoutPayment(raw)){
    const state=raw.status==='refunded'?'refunded':'unpaid'
    const final=!!row.intent.route&&(state==='refunded'||raw.status==='failed')
    const result=await query(`UPDATE pocket_personal_ngn_orders SET state=$3,updated_at=now(),
      paid_at=CASE WHEN $4 THEN coalesce(paid_at,now()) ELSE paid_at END,next_check=null
      WHERE owner=$1 AND reference=$2 AND state='awaiting' AND ($3='refunded' OR paid_at IS NULL)`,[owner,reference,state,final])
    if(result.rowCount&&final)void import('./naira-settlement.js').then(m=>m.notify(reference)).catch(()=>{})
    return {state:result.rowCount?state:'checking'}
  }
  const paid=raw.status==='settled'||(typeof raw.amountPaid==='string'&&/^\d+(\.\d+)?$/.test(raw.amountPaid)&&Number(raw.amountPaid)>0)
  if(paid&&row.intent.route)await query("UPDATE pocket_personal_ngn_orders SET paid_at=now() WHERE reference=$1 AND paid_at IS NULL AND state='awaiting'",[reference])
  // Expiry closes the instructions, never assume a refund or a credit.
  if(raw.status!=='settled'||!/^0x[a-fA-F0-9]{64}$/.test(raw.txHash))
    {
      const expiry=Math.min(Date.parse(row.details.expiresAt),Date.parse(raw.providerAccount?.validUntil??row.details.expiresAt))
      if(raw.statusDetail||raw.txHash||!['initiated','pending'].includes(raw.status)||
        (raw.amountPaid!=null&&!/^0+(\.0+)?$/.test(raw.amountPaid)))return {state:'checking'}
      if(expiry<=Date.now())return {state:'checking',expired:true}
      // Never serve the saved account if provider instructions changed.
      const fresh=instructions(row.intent,raw)
      const expiresAt=matchingExpiry(row.details,fresh)
      if(!expiresAt)return {state:'checking'}
      return {state:'awaiting',expiresAt}
    }
  const [chain,receipt]=await Promise.all([base.getChainId(),base.getTransactionReceipt({hash:raw.txHash as `0x${string}`})])
  const evidence=verifyDelivery(row.intent,row.details,raw,chain,receipt)
  const delivery={amount:evidence.amount,adjusted:!!evidence.adjusted,rate:evidence.rate??row.intent.rate}
  const claimed=await query(`UPDATE pocket_personal_ngn_orders SET state='ready_for_review',proof=$3,delivery=$4,updated_at=now(),next_check=null
    WHERE owner=$1 AND reference=$2 AND state='awaiting' RETURNING reference`,[owner,reference,evidence.proof,delivery])
  if(row.intent.route){
    if(claimed.rowCount)void import('./naira-settlement.js').then(m=>m.settle(reference)).catch(()=>console.warn('[naira] settlement deferred'))
    return {state:'processing'}
  }
  return claimed.rowCount?{state:'ready_for_review',...delivery}:{state:'checking'}
}

let initialized:Promise<void>|undefined
export function initNaira(){
  return initialized??=initializeNairaJournal().catch(error=>{initialized=undefined;throw error})
}
export async function activeNaira(owner:string,base:ReceiptReader,includeClosed=false){
  await initNaira()
  const {rows:[row]}=await query(`SELECT reference,details,state,intent->>'amountNgn' AS requested,intent ? 'route' AS automatic FROM pocket_personal_ngn_orders
    WHERE owner=$1 AND state IN ('creating','awaiting','ready_for_review') ORDER BY created_at DESC LIMIT 1`,[owner])
  if(!row){
    // A webhook may have closed the order between two visible status polls.
    if(includeClosed){
      const {rows:[last]}=await query("SELECT state FROM pocket_personal_ngn_orders WHERE owner=$1 ORDER BY created_at DESC LIMIT 1",[owner])
      if(last&&['unpaid','completed','refunded'].includes(last.state))return {state:last.state}
      if(last)return {state:'checking'}
    }
    return {state:'idle'}
  }
  if(row.state==='creating'){
    // Claim a lookup slot across processes. Never resubmit or release an
    // ambiguous transfer simply because it is absent from the latest page.
    const slot=await query("UPDATE pocket_personal_ngn_orders SET updated_at=now() WHERE owner=$1 AND reference=$2 AND state='creating' AND updated_at<now()-interval '25 seconds' RETURNING reference",[owner,row.reference])
    if(!slot.rowCount)return {state:'checking'}
    const raw=await findRecentPersonalOrder(row.reference)
    if(!raw)return {state:'checking'}
    try{row.details=await bindPersonalOrder(owner,row.reference,raw)}
    catch(error){
      if(error instanceof PaycrestRequestError&&error.code==='NGN_DECLINED')return {state:'unpaid'}
      throw error
    }
  }
  const status=await reconcilePersonalOrder(owner,row.reference,base).catch(async error=>{
    if(row.automatic){
      const [saved]=await nairaReceipts(owner,row.reference)
      if(saved)return {state:'processing'}
    }
    throw error
  })
  const current=row.automatic?await nairaReceipts(owner,row.reference):[]
  if(current.length)return current[0]
  if(status.state==='awaiting'){
    if(!row.details)return {state:'checking'}
    const {holder,account,bank,payerAmount,usdc}=row.details
    const expiresAt='expiresAt' in status?status.expiresAt:row.details.expiresAt
    return {state:'awaiting',...(row.automatic?{reference:row.reference}:{}),details:{requested:row.requested,holder,account,bank,payerAmount,expiresAt,usdc}}
  }
  if(status.state==='ready_for_review')return {...status,reference:row.reference}
  if('expired' in status&&status.expired)return {state:'checking',expired:true}
  return {state:status.state==='creating'?'checking':status.state}
}

// A signed webhook is a wake-up signal. Re-read the order using sender credentials.
export async function resumeNairaWebhook(reference:string,id:string){
  await initNaira()
  const {rows:[row]}=await query("SELECT owner,state FROM pocket_personal_ngn_orders WHERE reference=$1",[reference])
  if(!row)return
  if(row.state==='creating'){
    const raw=await readPaycrestOrderSnapshot(id)
    try{await bindPersonalOrder(row.owner,reference,raw)}
    catch(error){if(error instanceof PaycrestRequestError&&error.code==='NGN_DECLINED')return;throw error}
  }
  const {bankGatewayRuntime}=await import('./gateway-review.js')
  const base=bankGatewayRuntime().clients.base
  if(base)await reconcilePersonalOrder(row.owner,reference,base)
}

// A missed webhook must not depend on the customer keeping the sheet open.
// Claim only due rows. Never create orders, initiate deposits or infer payment.
export async function reconcileExpiredNaira(base:ReceiptReader){
  await initNaira()
  const {rows}=await query(`WITH due AS (
    SELECT reference FROM pocket_personal_ngn_orders
    WHERE state='awaiting' AND ((details->>'expiresAt')::timestamptz<=now() OR intent ? 'route')
      AND updated_at < now() - CASE
        WHEN (details->>'expiresAt')::timestamptz < now()-interval '1 day' THEN interval '6 hours'
        WHEN (details->>'expiresAt')::timestamptz < now()-interval '1 hour' THEN interval '15 minutes'
        ELSE interval '1 minute' END
    ORDER BY updated_at LIMIT 5 FOR UPDATE SKIP LOCKED
  ) UPDATE pocket_personal_ngn_orders o SET updated_at=now()
    FROM due WHERE o.reference=due.reference RETURNING o.owner,o.reference`)
  const results=await Promise.allSettled(rows.map(r=>reconcilePersonalOrder(r.owner,r.reference,base)))
  if(results.some(r=>r.status==='rejected'))throw Error('Naira status deferred')
  return rows.length
}

let reconciling=false
export async function drainExpiredNaira(){
  if(reconciling||process.env.POCKET_NAIRA_FUNDING!=='true')return
  reconciling=true
  try{
    const {bankGatewayRuntime}=await import('./gateway-review.js')
    const base=bankGatewayRuntime().clients.base
    if(base)await reconcileExpiredNaira(base)
    await import('./naira-settlement.js').then(m=>m.recoverNaira())
  }finally{reconciling=false}
}

export async function nairaReceipts(owner:string,reference?:string){
  await initNaira()
  const {rows}=await query(`SELECT reference,state,delivery,intent,details,paid_at,updated_at,base_hash FROM pocket_personal_ngn_orders
    WHERE owner=$1 AND intent ? 'route' AND paid_at IS NOT NULL AND ($2::text IS NULL OR reference=$2)
    ORDER BY paid_at DESC LIMIT 250`,[owner,reference??null])
  return rows.map(r=>({
    reference:String(r.reference),state:r.state==='unpaid'?'failed':r.state==='refunded'?'refunded':r.state==='completed'?'completed':'processing',
    amount:r.delivery?.amount as string|undefined,requested:String(r.intent.amountNgn),transfer:String(r.details.payerAmount),
    rate:String(r.delivery?.rate??r.intent.rate),adjusted:!!r.delivery?.adjusted,
    ts:new Date(r.paid_at).getTime(),hash:r.base_hash||''
  }))
}

export async function nairaHistory(owner:string){
 return (await nairaReceipts(owner)).map(r=>({
   eventId:'naira:'+r.reference,providerReference:r.reference,txHash:r.hash,ts:r.ts,chain:'base' as const,
   source:'gateway-deposit',direction:'in' as const,activityLabel:r.state==='completed'?'Cash added':
    r.state==='failed'?'Deposit failed':r.state==='refunded'?'Deposit refunded':'Adding cash',
   payer:'Bank transfer',memo:'Naira deposit',paycrestStatus:r.state,assetSymbol:r.state==='completed'?'USDC':'NGN',
   amount:r.state==='completed'?r.amount!:r.transfer,cashFunding:true,cashReceivedAmount:r.state==='completed'?r.amount:undefined,
   nairaReceipt:r
 }))
}

// Background reads never fetch payment instructions or trigger a new external action.
export async function followOrder(owner:string,reference:string){
 await initNaira()
 const {rows:[r]}=await query(`SELECT state,paid_at FROM pocket_personal_ngn_orders WHERE owner=$1 AND reference=$2 AND intent ? 'route'`,[owner,reference])
 const state=!r?'unknown':r.state==='unpaid'&&r.paid_at?'failed':['refunded','completed','unpaid'].includes(r.state)?r.state:r.paid_at?'processing':'awaiting'
 return {reference,state}
}
