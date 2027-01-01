// Read-only access for signed historical receipts. No bridge requests or checkout creation.
import {createHmac,timingSafeEqual} from 'node:crypto'
import {hasRenderDurableStore, readDurableJson} from './render-durable-store.js'
type FundingNetwork='base'|'arbitrum'
const STORE_KEY = (process.env.POLYMARKET_FUNDING_CHECKOUT_STORE_KEY ?? 'hashpaylink:polymarket-funding-checkouts:v1').trim()
type FundingRecord = {
  environment?: 'live'
  id: string
  checkoutId: string
  partnerId: string
  targetWallet: string
  depositAddress: string
  networks: FundingNetwork[]
  amount: string
  returnUrl: string
  requestHash: string
  checkoutUrl: string
  paymentAttemptId: string
  expiresAt: string
  createdAt: string
  integrity: string
  observation?: {status:string;paymentStatus:string;bridgeStatus:string;network?:string;paymentTransaction?:string;bridgeTransaction?:string;observedAt:string}
}
type FundingStore = { records: Record<string, FundingRecord>; idempotency: Record<string, string> }

function unsigned(record: FundingRecord) {
  const { integrity: _integrity, ...value } = record
  return value
}

function sign(record: Omit<FundingRecord, 'integrity'>, secret: string) {
  return createHmac('sha256', secret).update(JSON.stringify([
    record.id, record.checkoutId, record.partnerId, record.targetWallet, record.depositAddress,
    record.networks, record.amount, record.returnUrl, record.requestHash, record.checkoutUrl,
    record.paymentAttemptId, record.expiresAt, record.createdAt,
  ])).digest('hex')
}

function valid(record: FundingRecord, secret: string) {
  if (!/^[a-f0-9]{64}$/.test(record.integrity)) return false
  return timingSafeEqual(Buffer.from(sign(unsigned(record), secret), 'hex'), Buffer.from(record.integrity, 'hex'))
}

export async function readVerifiedFundingActivityRecords(ids:string[],projectId:string) {
 const secret=(process.env.HOSTED_CHECKOUT_SIGNING_SECRET??'').trim()
 if(secret.length<32||!hasRenderDurableStore())return new Map<string,FundingRecord>()
 const store=await readDurableJson<FundingStore>(STORE_KEY)
 return new Map(ids.flatMap(id=>{const record=store?.records?.[id];return record&&record.partnerId===projectId&&valid(record,secret)?[[id,record] as const]:[]}))
}
