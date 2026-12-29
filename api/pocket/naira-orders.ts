import {queryDurablePostgres as query} from '../render-durable-store.js'
import {findRecentPersonalOrder,PaycrestRequestError,submitPersonalNairaOrder,readPaycrestOrderSnapshot,verifyPaycrestAccount} from '../paycrest-pos.js'
import {storedNairaPayer} from './kyc-v3.js'
import {requirePocketBasicKyc} from './kyc-level.js'
import {bindNairaPayer,closedWithoutPayment,instructions,personalOrder,verifyDelivery,type Intent} from './naira-funding.js'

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
    VALUES($1,$2,$3,'creating') ON CONFLICT DO NOTHING RETURNING reference`,[i.reference,i.owner,{owner:i.owner,reference:i.reference,wallet:i.wallet,amountNgn:i.amountNgn,rate:i.rate}])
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
    const {rows:[deposit]}=await query("SELECT id,state FROM pocket_gateway_deposit_v1 WHERE owner=$1 AND minimum_source=$2 AND state IN ('creating','approval','settling','completed')",[owner,'ngn:'+reference])
    if(deposit?.state==='completed'){
      await query("UPDATE pocket_personal_ngn_orders SET state='completed',updated_at=now() WHERE owner=$1 AND reference=$2 AND state='ready_for_review'",[owner,reference])
      return {state:'completed'}
    }
    return {state:row.state,...row.delivery,depositId:deposit?.id}
  }
  if(row.state!=='awaiting'||!row.details)return {state:row.state}
  const raw=await readPaycrestOrderSnapshot(row.details.id) as {status:string;reference:string;txHash:string}
  if(raw.reference!==reference)throw Error('Order mismatch.')
  if(raw.status==='refunded'||closedWithoutPayment(raw)){
    const state=raw.status==='refunded'?'refunded':'unpaid'
    const result=await query(`UPDATE pocket_personal_ngn_orders SET state=$3,updated_at=now()
      WHERE owner=$1 AND reference=$2 AND state='awaiting'`,[owner,reference,state])
    return {state:result.rowCount?state:'checking'}
  }
  // Expiry closes the instructions, never assume a refund or a credit.
  if(raw.status!=='settled'||!/^0x[a-fA-F0-9]{64}$/.test(raw.txHash))
    {
      if(Date.parse(row.details.expiresAt)<=Date.now()||!['initiated','pending'].includes(raw.status))return {state:'checking'}
      // Never serve the saved account if provider instructions changed.
      const fresh=instructions(row.intent,raw)
      if(Object.keys(fresh).some(k=>fresh[k as keyof Order]!==row.details![k as keyof Order]))return {state:'checking'}
      return {state:'awaiting'}
    }
  const [chain,receipt]=await Promise.all([base.getChainId(),base.getTransactionReceipt({hash:raw.txHash as `0x${string}`})])
  const evidence=verifyDelivery(row.intent,row.details,raw,chain,receipt)
  const delivery={amount:evidence.amount,adjusted:!!evidence.adjusted,rate:evidence.rate??row.intent.rate}
  const claimed=await query(`UPDATE pocket_personal_ngn_orders SET state='ready_for_review',proof=$3,delivery=$4,updated_at=now()
    WHERE owner=$1 AND reference=$2 AND state='awaiting' RETURNING reference`,[owner,reference,evidence.proof,delivery])
  return claimed.rowCount?{state:'ready_for_review',...delivery}:{state:'checking'}
}

let initialized:Promise<void>|undefined
export function initNaira(){
  return initialized??=initializeNairaJournal().catch(error=>{initialized=undefined;throw error})
}
export async function activeNaira(owner:string,base:ReceiptReader){
  await initNaira()
  const {rows:[row]}=await query(`SELECT reference,details,state FROM pocket_personal_ngn_orders
    WHERE owner=$1 AND state IN ('creating','awaiting','ready_for_review') ORDER BY created_at DESC LIMIT 1`,[owner])
  if(!row)return {state:'idle'}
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
  const status=await reconcilePersonalOrder(owner,row.reference,base)
  if(status.state==='awaiting'){
    if(!row.details)return {state:'checking'}
    const {holder,account,bank,payerAmount,expiresAt,usdc}=row.details
    return {state:'awaiting',details:{holder,account,bank,payerAmount,expiresAt,usdc}}
  }
  if(status.state==='ready_for_review')return {...status,reference:row.reference}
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
