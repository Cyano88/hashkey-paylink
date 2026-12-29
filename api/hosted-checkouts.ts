import {validatePayerCheckoutFees,type PayerCheckoutFeeEvidence} from '../src/lib/payerCheckoutFees.js'
import {createHostedSettlementRefresh} from './hosted-settlement-refresh.js'
import {validateMerchantPaymentFees,type MerchantPaymentFees} from '../src/lib/merchantPaymentFees.js'
import {validateCheckoutCurrency,quoteCheckoutPricing} from './checkout-pricing.js'
import {checkoutPricingFields,type CheckoutPricing} from '../src/lib/checkoutPricing.js'
import {checkoutChildStatusRequest} from './checkout-child-request.js'
import {checkoutSelectionPublicResult} from './checkout-selection-result.js'
import hostedBscCheckoutsHandler,{isBscCheckoutId,createHostedBscCheckoutsHandler} from './hosted-bsc-checkouts.js'
import {acceptedCheckoutAssets} from '../src/lib/checkoutAcceptance.js'
import { isValidSolanaAddress } from '../src/lib/solanaAddress.js'
import hostedStockCheckoutsHandler, { isStockCheckoutId,createHostedStockCheckoutsHandler } from './hosted-stock-checkouts.js'
import {createCheckoutSelectionHandler,isCheckoutSelection} from './checkout-selection.js'
import type {CheckoutCashPayer} from './checkout-cash.js'
import {checkoutSelectionChildPolicy} from './checkout-selection-policy.js'
import { assertLiveDeveloperRequest } from './developer-environment.js'
import { isAgentCheckoutNetwork } from '../src/lib/developerNetworkPolicy.js'
import { mutateWithDeveloperActivity } from './developer-activity-store.js'
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto'
import type { Request, Response } from 'express'
import { formatUnits, getAddress, isAddress } from 'viem'
import { hasRenderDurableStore, readDurableJson } from './render-durable-store.js'
import {isLocalSettlement,developerSettlementCurrency} from '../src/lib/developerSettlement.js'
import { dispatchDeveloperWebhook, prepareDeveloperNairaCheckout, resolveDeveloperApiKeyPolicy, type DeveloperCheckoutPolicy } from './developer-projects.js'
import { paymentExecutionRepository, type PaymentExecutionRepository } from './pocket/payment-execution-intents.js'
import { ensureHostedCheckoutExecution, expireHostedCheckoutExecution, syncHostedCheckoutExecution } from './pocket/hosted-checkout-payment-executions.js'

const STORE_KEY = (process.env.HOSTED_CHECKOUT_STORE_KEY ?? 'hashpaylink:hosted-checkouts:v2').trim()
const NETWORKS = new Set(['base', 'arc', 'arbitrum', 'solana', 'ethereum', 'polygon'])
const KINDS = new Set(['usdc_request', 'service'])
const CHECKOUT_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000
const MAX_CHECKOUT_RECORDS = 20_000
const WEBHOOK_EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000
const MAX_TERMINAL_WEBHOOK_EVENTS = 10_000
const WEBHOOK_LEASE_MS = 30_000
const WEBHOOK_MAX_ATTEMPTS = 12
const WEBHOOK_RETRY_DELAYS_MS = [10_000, 30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000]

export type HostedCheckoutNetwork = 'base' | 'arbitrum' | 'arc' | 'ethereum' | 'polygon' | 'solana'
export type HostedCheckoutPaymentOption = { network: HostedCheckoutNetwork; recipient: string }
export type HostedCheckoutMode = 'human' | 'agentic'
export type HostedCheckoutAgenticType = 'creator_earnings' | 'agent_treasury'
type PartnerPolicy = { partnerId: string; allowedOrigins: string[] } | DeveloperCheckoutPolicy
type VerifiedProviderRouting = {
  capability: 'polymarket_funding'
  defaultNetwork: HostedCheckoutNetwork
  paymentOptions: HostedCheckoutPaymentOption[]
  funding: {
    provider: 'polymarket'
    requestId: string
    targetWallet: string
    depositAddress: string
  }
}
const verifiedProviderRouting = new WeakMap<Request, VerifiedProviderRouting>()
type HostedCheckoutPayment = {
  payerFees?:PayerCheckoutFeeEvidence
  fees?:MerchantPaymentFees
  status: 'processing' | 'paid' | 'failed'
  referenceType?: 'evm_tx_hash' | 'circle_gateway_transfer' | 'solana_signature'
  txHash: string
  payer: string
  amount: string
  confirmedAt: string
  network?: HostedCheckoutNetwork
}
export type HostedCheckoutAgenticAttempt = {
  signatureHash: string
  nonce: string
  payer: string
  network: HostedCheckoutNetwork
  startedAt: string
}
export type HostedCheckoutPaymentAttempt = {
  id: string
  mode: HostedCheckoutMode
  status: 'pending' | 'processing' | 'paid' | 'failed'
  network?: HostedCheckoutNetwork
  recipient?: string
  returnUrl: string
  amount: string
  createdAt: string
  updatedAt: string
  referenceType?: 'evm_tx_hash' | 'circle_gateway_transfer' | 'solana_signature'
  transaction?: string
  payer?: string
  confirmedAt?: string
  receiptId?: string
  receiptUrl?: string
}
type HostedCheckoutSettlement = {
  fees?:MerchantPaymentFees
  netAmountNgn?:string
  mode: 'ngn' | 'ugx'
  provider: 'paycrest'
  orderId: string
  intentId: string
  requestedUsdc: string
  amountNgn: string
  bankName: string
  bankLast4: string
  accountName: string
}
export type CheckoutRecord = {
  cashPayer?:CheckoutCashPayer
  marketplaceCashOnly?:true
  feePayer?:'merchant'|'payer'
  pricing?:CheckoutPricing
  environment?: 'live'
  id: string
  partnerId: string
  kind: 'usdc_request' | 'service'
  merchantName: string
  brandImageUrl?: string
  title: string
  description: string
  amount: string
  flexible: boolean
  asset?: 'USDC' | 'USDT'
  network: HostedCheckoutNetwork
  recipient: string
  paymentOptions?: HostedCheckoutPaymentOption[]
  arcMainnetChainId?: 5042
  memo: string
  returnUrl: string
  createdAt: string
  expiresAt: string
  requestHash: string
  checkoutMode?: HostedCheckoutMode
  agenticType?: HostedCheckoutAgenticType
  providerFunding?: VerifiedProviderRouting['funding']
  settlement?: HostedCheckoutSettlement
  payout?: { status: string; deliveredAt?: string }
  integrity: string
  payment?: HostedCheckoutPayment
  paymentAttempts?: HostedCheckoutPaymentAttempt[]
  agenticAttempts?: HostedCheckoutAgenticAttempt[]
}
type HostedCheckoutAttemptRecord = Pick<CheckoutRecord, 'id' | 'createdAt' | 'checkoutMode' | 'network' | 'recipient' | 'paymentOptions' | 'returnUrl' | 'amount' | 'paymentAttempts'>
export type HostedCheckoutWebhookEvent = {
  id: string
  partnerId: string
  event: string
  data: Record<string, unknown>
  createdAt: string
  attempts: number
  nextAttemptAt: string
  status: 'pending' | 'delivering' | 'delivered' | 'dead'
  leaseUntil?: string
  deliveredAt?: string
  deadAt?: string
  lastError?: string
}
type CheckoutStore = { checkouts: Record<string, CheckoutRecord>; idempotency: Record<string, string>; outbox?: HostedCheckoutWebhookEvent[] }

type Dependencies = {
  refreshSettlement?: (record:CheckoutRecord)=>Promise<void>
  cashPayer?:CheckoutCashPayer
  quotePricing?:typeof quoteCheckoutPricing
  expiryLimit?: () => number
  hasStore: () => boolean
  read: (key: string) => Promise<CheckoutStore | undefined>
  mutate: (key: string, update: (current: CheckoutStore | undefined) => CheckoutStore) => Promise<CheckoutStore>
  policy: (req: Request) => PartnerPolicy | null | Promise<PartnerPolicy | null>
  notify: typeof dispatchDeveloperWebhook
  prepareNaira: typeof prepareDeveloperNairaCheckout
  signingSecret: () => string
  createId: () => string
  now: () => Date
  executions: PaymentExecutionRepository
}

function clean(value: unknown, max: number) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function parsePolicies(): Record<string, PartnerPolicy> {
  const raw = (process.env.HASH_PAYLINK_PARTNER_API_KEYS ?? '').trim()
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, { partnerId?: unknown; allowedOrigins?: unknown }>
      return Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => {
        const partnerId = clean(value?.partnerId, 64)
        const allowedOrigins = Array.isArray(value?.allowedOrigins)
          ? Array.from(new Set(value.allowedOrigins.map(item => normalizedOrigin(clean(item, 240))).filter(Boolean)))
          : []
        return key && partnerId ? [[key, { partnerId, allowedOrigins }]] : []
      }))
    } catch {
      return {}
    }
  }
  const single = (process.env.HASH_PAYLINK_PARTNER_API_KEY ?? '').trim()
  return single ? { [single]: { partnerId: 'private-beta', allowedOrigins: [] } } : {}
}

function resolveConfiguredPartnerPolicy(req: Pick<Request, 'headers'>) {
  const bearer = String(req.headers.authorization ?? '').match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  const apiKey = clean(req.headers['x-api-key'], 240) || bearer || ''
  const policies = parsePolicies()
  return apiKey && Object.prototype.hasOwnProperty.call(policies, apiKey) ? policies[apiKey] : null
}

export async function resolveHostedCheckoutPartnerPolicy(req: Pick<Request, 'headers'>) {
  return resolveConfiguredPartnerPolicy(req) ?? await resolveDeveloperApiKeyPolicy(req)
}

const defaults: Dependencies = {
  refreshSettlement:createHostedSettlementRefresh({now:Date.now,read:async id=>(await import('./paycrest-pos.js')).getPaycrestPosOrder(id),refresh:async id=>(await import('./paycrest-pos.js')).refreshPaycrestOrderStatus(id)}),
  hasStore: hasRenderDurableStore,
  read: readDurableJson,
  mutate: (key, update) => mutateWithDeveloperActivity<CheckoutStore>('checkout', key, update),
  policy: resolveHostedCheckoutPartnerPolicy,
  notify: dispatchDeveloperWebhook,
  prepareNaira: prepareDeveloperNairaCheckout,
  signingSecret: () => (process.env.HOSTED_CHECKOUT_SIGNING_SECRET ?? '').trim(),
  createId: () => `chk_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
  now: () => new Date(),
  executions: paymentExecutionRepository,
}

function enqueueWebhook(store: CheckoutStore, partnerId: string, event: string, data: Record<string, unknown>, now: Date) {
  if(partnerId.startsWith('xpay:'))return store
  const createdAt = now.toISOString()
  const item: HostedCheckoutWebhookEvent = {
    id: `evt_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
    partnerId,
    event,
    data,
    createdAt,
    attempts: 0,
    nextAttemptAt: createdAt,
    status: 'pending',
  }
  return { ...store, outbox: [...(store.outbox ?? []), item] }
}

export async function drainHostedCheckoutWebhookOutbox(dependencies: Dependencies = defaults, maxEvents = 10) {
  if (!dependencies.hasStore()) return 0
  let delivered = 0
  for (let index = 0; index < Math.max(0, Math.min(maxEvents, 100)); index += 1) {
    let claimed: HostedCheckoutWebhookEvent | undefined
    const claimedAt = dependencies.now()
    await dependencies.mutate(STORE_KEY, current => {
      const safe = current ?? { checkouts: {}, idempotency: {} }
      const nowMs = claimedAt.getTime()
      const candidate = (safe.outbox ?? []).find(item =>
        (item.status === 'pending' && Date.parse(item.nextAttemptAt) <= nowMs)
        || (item.status === 'delivering' && Date.parse(item.leaseUntil ?? '') <= nowMs)
      )
      if (!candidate) return safe
      claimed = {
        ...candidate,
        status: 'delivering',
        attempts: candidate.attempts + 1,
        leaseUntil: new Date(nowMs + WEBHOOK_LEASE_MS).toISOString(),
      }
      return { ...safe, outbox: (safe.outbox ?? []).map(item => item.id === candidate.id ? claimed! : item) }
    })
    if (!claimed) break

    let failure = ''
    try {
      const deliveryResult = await dependencies.notify(
        claimed.partnerId,
        claimed.event,
        claimed.data,
        { eventId: claimed.id, createdAt: claimed.createdAt },
      )
      if (deliveryResult.status !== 'sent') {
        failure = `Webhook delivery skipped: ${deliveryResult.reason}.`
      }
    } catch (error) {
      failure = error instanceof Error ? error.message.slice(0, 240) : 'Webhook delivery failed.'
    }
    const completedAt = dependencies.now()
    await dependencies.mutate(STORE_KEY, current => {
      const safe = current ?? { checkouts: {}, idempotency: {} }
      return {
        ...safe,
        outbox: (safe.outbox ?? []).map(item => {
          if (item.id !== claimed!.id || item.status !== 'delivering') return item
          if (!failure) return { ...item, status: 'delivered' as const, deliveredAt: completedAt.toISOString(), leaseUntil: undefined, lastError: undefined }
          const dead = item.attempts >= WEBHOOK_MAX_ATTEMPTS
          const delay = WEBHOOK_RETRY_DELAYS_MS[Math.min(item.attempts - 1, WEBHOOK_RETRY_DELAYS_MS.length - 1)]
          return {
            ...item,
            status: dead ? 'dead' as const : 'pending' as const,
            nextAttemptAt: new Date(completedAt.getTime() + delay).toISOString(),
            leaseUntil: undefined,
            deadAt: dead ? completedAt.toISOString() : undefined,
            lastError: failure,
          }
        }),
      }
    })
    if (!failure) delivered += 1
  }
  return delivered
}

function startWebhookDrain(dependencies: Dependencies) {
  void drainHostedCheckoutWebhookOutbox(dependencies).catch(error => {
    console.error('[developer-webhook] outbox drain failed:', error instanceof Error ? error.message : String(error))
  })
}

function canonical(record: Omit<CheckoutRecord, 'integrity'>) {
  // JSONB does not preserve object key order. Sign a fixed field sequence so
  // verification remains stable after a durable Postgres round trip.
  const fields: unknown[] = [
    record.id,
    record.partnerId,
    record.kind,
    record.merchantName,
    record.title,
    record.description,
    record.amount,
    record.flexible,
    record.network,
    record.recipient,
    record.memo,
    record.returnUrl,
    record.createdAt,
    record.expiresAt,
    record.requestHash,
  ]
  if(record.cashPayer)fields.push(['cashPayer',record.cashPayer.owner,record.cashPayer.address])
  if(record.marketplaceCashOnly)fields.push(['marketplaceCashOnly',true])
  if(record.feePayer)fields.push(['feePayer',record.feePayer])
  if(record.pricing)fields.push(['pricing',checkoutPricingFields(record.pricing)])
  if(record.asset !== undefined) fields.push(['asset',record.asset])
  // Keep the legacy single-network signature byte-for-byte stable. New
  // multi-network records append their immutable routing table.
  if (record.paymentOptions !== undefined) {
    fields.push(record.paymentOptions.map(option => [option.network, option.recipient]))
  }
  if(record.settlement?.fees)fields.push(['merchantSettlementFees',record.settlement.fees.payer,record.settlement.fees.rounding||'',record.settlement.fees.platformFee,record.settlement.fees.networkFee,record.settlement.fees.netAmount,record.settlement.netAmountNgn||''])
  if (record.settlement !== undefined) {
    fields.push([
      record.settlement.mode,
      record.settlement.provider,
      record.settlement.orderId,
      record.settlement.intentId,
      record.settlement.requestedUsdc,
      record.settlement.amountNgn,
      record.settlement.bankName,
      record.settlement.bankLast4,
      record.settlement.accountName,
    ])
  }
  if (record.checkoutMode !== undefined) {
    fields.push(record.checkoutMode, record.agenticType ?? '')
  }
  if (record.providerFunding !== undefined) {
    fields.push([
      record.providerFunding.provider,
      record.providerFunding.requestId,
      record.providerFunding.targetWallet,
      record.providerFunding.depositAddress,
    ])
  }
  if (record.arcMainnetChainId !== undefined) fields.push(['arcMainnetChainId', record.arcMainnetChainId])
  if (record.brandImageUrl !== undefined) fields.push(record.brandImageUrl)
  return JSON.stringify(fields)
}

function sign(record: Omit<CheckoutRecord, 'integrity'>, secret: string) {
  return createHmac('sha256', secret).update(canonical(record)).digest('hex')
}

function integrityValid(record: CheckoutRecord, secret: string) {
  if ((record.network === 'arc' || record.paymentOptions?.some(option => option.network === 'arc')) && record.arcMainnetChainId !== 5042) return false
  if (!validCheckoutRouting(record)) return false
  if(record.asset !== undefined && !['USDC','USDT'].includes(record.asset)) return false
  if(record.asset === 'USDT' && (!acceptedCheckoutAssets(record.network).includes('USDT') || record.paymentOptions?.some(option=>!acceptedCheckoutAssets(option.network).includes('USDT')) || record.settlement || record.providerFunding || record.checkoutMode==='agentic')) return false
  if (!/^[a-f0-9]{64}$/.test(record.integrity)) return false
  const { integrity, ...unsigned } = record
  const expected = sign(unsigned, secret)
  const actualBuffer = Buffer.from(integrity)
  const expectedBuffer = Buffer.from(expected)
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
}

export function hostedCheckoutMode(record: Pick<CheckoutRecord, 'checkoutMode'>): HostedCheckoutMode {
  // Records created before the forward-only contract were human-first. Keep
  // them readable without ever issuing a new mixed-mode checkout.
  return record.checkoutMode === 'agentic' ? 'agentic' : 'human'
}

function paymentAttemptId(record: Pick<CheckoutRecord, 'id' | 'createdAt'>) {
  return `pat_${createHash('sha256').update(`${record.id}:${record.createdAt}`).digest('hex').slice(0, 24)}`
}

function initialPaymentAttempt(record: Pick<CheckoutRecord, 'id' | 'createdAt' | 'checkoutMode' | 'network' | 'recipient' | 'paymentOptions' | 'returnUrl' | 'amount'>): HostedCheckoutPaymentAttempt {
  const mode = hostedCheckoutMode(record)
  const routeIsSelected = mode === 'agentic' || hostedCheckoutPaymentOptions(record).length === 1
  return {
    id: paymentAttemptId(record),
    mode,
    status: 'pending',
    ...(routeIsSelected ? { network: record.network, recipient: record.recipient } : {}),
    returnUrl: record.returnUrl,
    amount: record.amount,
    createdAt: record.createdAt,
    updatedAt: record.createdAt,
  }
}

export function hostedCheckoutPaymentAttempt(record: HostedCheckoutAttemptRecord) {
  return record.paymentAttempts?.[record.paymentAttempts.length - 1] ?? initialPaymentAttempt(record)
}

export async function selectHostedCheckoutPaymentNetwork(input: {
  id: string
  attemptId: string
  network: string
}, dependencies: Dependencies = defaults) {
  const id = clean(input.id, 80)
  const attemptId = clean(input.attemptId, 80)
  const network = clean(input.network, 20).toLowerCase()
  if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(id) || !/^pat_[a-f0-9]{24}$/.test(attemptId)) throw new Error('Invalid hosted checkout attempt.')
  if (!NETWORKS.has(network)) throw new Error('Hosted checkout payment network is invalid.')
  const secret = dependencies.signingSecret()
  if (!dependencies.hasStore() || secret.length < 32) throw new Error('Hosted checkout storage is unavailable.')
  let selected: HostedCheckoutPaymentAttempt | null = null
  await dependencies.mutate(STORE_KEY, current => {
    const safe = current ?? { checkouts: {}, idempotency: {} }
    const record = safe.checkouts[id]
    if (!record || !integrityValid(record, secret) || hostedCheckoutMode(record) !== 'human') throw new Error('Hosted checkout is invalid.')
    if (dependencies.now().getTime() >= Date.parse(record.expiresAt)) throw new Error('Hosted checkout expired.')
    const currentAttempt = hostedCheckoutPaymentAttempt(record)
    if (currentAttempt.id !== attemptId) throw new Error('Payment attempt does not match this checkout.')
    const option = hostedCheckoutPaymentOption(record, network)
    if (!option) throw new Error('Hosted checkout payment network is not available.')
    if (currentAttempt.network && currentAttempt.network !== option.network) throw new Error('Payment attempt is already locked to another network.')
    // Preparing a local-currency payout marks the attempt processing before
    // signing. Reaffirming that exact route must not restart or reset it.
    if (currentAttempt.status === 'processing' && currentAttempt.network === option.network && currentAttempt.recipient === option.recipient) {
      selected = currentAttempt
      return safe
    }
    if (currentAttempt.status !== 'pending') throw new Error('Payment attempt has already started.')
    const paymentAttempts = updateCurrentPaymentAttempt(record, attempt => ({
      ...attempt,
      network: option.network,
      recipient: option.recipient,
      updatedAt: dependencies.now().toISOString(),
    }))
    selected = paymentAttempts[paymentAttempts.length - 1]
    return { ...safe, checkouts: { ...safe.checkouts, [id]: { ...record, paymentAttempts } } }
  })
  if (!selected) throw new Error('Hosted checkout payment network could not be selected.')
  return { ...(selected as HostedCheckoutPaymentAttempt) }
}

function publicPaymentAttempt(record: CheckoutRecord, includeTransaction = false) {
  return publicPaymentAttemptValue(hostedCheckoutPaymentAttempt(record), includeTransaction)
}

function publicPaymentAttemptValue(value: HostedCheckoutPaymentAttempt, includeTransaction = false) {
  const { returnUrl: _returnUrl, recipient: _recipient, payer: _payer, transaction, ...attempt } = value
  return includeTransaction ? { ...attempt, ...(transaction ? { transaction } : {}), ...(_payer ? { payer: _payer } : {}) } : attempt
}

function updateCurrentPaymentAttempt(
  record: CheckoutRecord,
  update: (attempt: HostedCheckoutPaymentAttempt) => HostedCheckoutPaymentAttempt,
) {
  const attempts = record.paymentAttempts?.length ? [...record.paymentAttempts] : [initialPaymentAttempt(record)]
  attempts[attempts.length - 1] = update(attempts[attempts.length - 1])
  return attempts
}

export async function readVerifiedCheckoutActivityRecords(ids:string[],projectId:string) {
  if(!defaults.hasStore()||defaults.signingSecret().length<32)return new Map<string,CheckoutRecord>()
  const store=await defaults.read(STORE_KEY),secret=defaults.signingSecret()
  return new Map(ids.flatMap(id=>{const record=store?.checkouts?.[id];return record&&record.partnerId===projectId&&integrityValid(record,secret)?[[id,record] as const]:[]}))
}

export async function readVerifiedHostedCheckoutRecord(id: string, options: { allowExpiredForReconciliation?: boolean } = {}) {
  const normalizedId = clean(id, 80)
  if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(normalizedId) || !defaults.hasStore()) return null
  const secret = defaults.signingSecret()
  if (secret.length < 32) return null
  const store = await defaults.read(STORE_KEY)
  const record = store?.checkouts?.[normalizedId]
  if (!record || !integrityValid(record, secret)) return null
  if (!options.allowExpiredForReconciliation && defaults.now().getTime() >= Date.parse(record.expiresAt)) return null
  if(!options.allowExpiredForReconciliation&&record.partnerId.startsWith('xpay:')){
    const {assertXPayHostedRoute}=await import('./pocket/xpay-hosted-destinations.js')
    await assertXPayHostedRoute(record.partnerId,record.network as import('./pocket/xpay-hosted-destinations.js').XPayHostedNetwork,record.recipient,record.asset||'USDC')
  }
  return { ...record }
}

export function hostedCheckoutPaymentOptions(record: Pick<CheckoutRecord, 'network' | 'recipient' | 'paymentOptions'>) {
  return record.paymentOptions?.map(option => ({ ...option })) ?? [{ network: record.network, recipient: record.recipient }]
}

export function hostedCheckoutPaymentOption(record: Pick<CheckoutRecord, 'network' | 'recipient' | 'paymentOptions'>, network: string) {
  return hostedCheckoutPaymentOptions(record).find(option => option.network === network) ?? null
}

export async function markHostedCheckoutPaid(input:Parameters<typeof recordPayment>[0],dependencies:Dependencies=defaults){
 return recordPayment(input,dependencies)
}

export async function settleGatewayCheckout(id:string){
 const {deliveredGatewayPayment}=await import('./marketplace/gateway-journal.js')
 const {binding,...payment}=await deliveredGatewayPayment(id)
 const units=BigInt(binding.amountUnits)
 const amount=String(units/1000000n)+'.'+String(units%1000000n).padStart(6,'0')
 return recordPayment({id,...payment,amount,network:'base',referenceType:'evm_tx_hash'},defaults,binding)
}

async function recordPayment(input: {
  payerFees?:PayerCheckoutFeeEvidence
  fees?:MerchantPaymentFees
  id: string
  txHash: string
  payer: string
  amount: string
  confirmedAt: string
  network?: string
  referenceType?: 'evm_tx_hash' | 'circle_gateway_transfer' | 'solana_signature'
}, dependencies: Dependencies, verified?:{projectId:string;checkoutIntegrity:string;holdingAddress:string}) {
  const id = clean(input.id, 80)
  if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(id)) throw new Error('Invalid hosted checkout id.')
  const txHash = clean(input.txHash, 88)
  const payer = clean(input.payer, 80)
  const amount = normalizePositiveUsdc(input.amount)
  const confirmedAt = clean(input.confirmedAt, 40)
  const requestedNetwork = clean(input.network, 20).toLowerCase()
  const referenceType = input.referenceType ?? 'evm_tx_hash'
  const confirmedAtMs = Date.parse(confirmedAt)
  if (referenceType === 'evm_tx_hash' && !/^0x[a-fA-F0-9]{64}$/.test(txHash)) throw new Error('Invalid hosted checkout transaction hash.')
  if (referenceType === 'circle_gateway_transfer' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(txHash)) throw new Error('Invalid Circle Gateway transfer id.')
  if(referenceType === 'solana_signature' && !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(txHash)) throw new Error('Invalid Solana transaction signature.')
  if (referenceType === 'solana_signature' ? !isValidSolanaAddress(payer) : !isAddress(payer)) throw new Error('Invalid hosted checkout payer.')
  if (!amount) throw new Error('Invalid hosted checkout amount.')
  if (!Number.isFinite(confirmedAtMs)) throw new Error('Invalid hosted checkout confirmation time.')
  const secret = dependencies.signingSecret()
  if (!dependencies.hasStore() || secret.length < 32) throw new Error('Hosted checkout storage is unavailable.')
  let result: CheckoutRecord | null = null
  let newlyPaid = false
  await dependencies.mutate(STORE_KEY, current => {
    const safe = current ?? { checkouts: {}, idempotency: {} }
    const record = safe.checkouts[id]
    if (!record || !integrityValid(record, secret)) {
      throw new Error('Hosted checkout is invalid.')
    }
    if(verified&&(!record.marketplaceCashOnly||verified.projectId!==record.partnerId||verified.checkoutIntegrity!==record.integrity||
      verified.holdingAddress.toLowerCase()!==record.recipient.toLowerCase()))throw Error('Gateway settlement binding changed.')
    if(record.marketplaceCashOnly&&!record.payment&&!verified)throw Error('Pocket Cash settlement verification required.')
    if (!record.flexible && hostedCheckoutAmountUnits(amount) !== hostedCheckoutAmountUnits(record.amount)) {
      throw new Error('Hosted checkout payment must match the exact requested amount.')
    }
    const paymentOptions = hostedCheckoutPaymentOptions(record)
    const selectedNetwork = requestedNetwork || (paymentOptions.length === 1 ? paymentOptions[0].network : '')
    if (!hostedCheckoutPaymentOption(record, selectedNetwork)) throw new Error('Hosted checkout payment network is invalid.')
    if((selectedNetwork === 'solana') !== (referenceType === 'solana_signature')) throw new Error('Payment reference does not match the selected network.')
    const currentAttempt = hostedCheckoutPaymentAttempt(record)
    if (hostedCheckoutMode(record) === 'human' && paymentOptions.length > 1 && currentAttempt.network !== selectedNetwork) {
      throw new Error('Hosted checkout payment attempt is not locked to this network.')
    }
    const createdAtMs = Date.parse(record.createdAt)
    const expiresAtMs = Date.parse(record.expiresAt)
    if (!Number.isFinite(createdAtMs) || !Number.isFinite(expiresAtMs)) throw new Error('Hosted checkout has an invalid payment window.')
    if (confirmedAtMs < createdAtMs) throw new Error('Hosted checkout payment confirmed before creation.')
    const gatewaySettlementGrace = referenceType === 'circle_gateway_transfer' ? 5 * 60_000 : 0
    if (confirmedAtMs > expiresAtMs + gatewaySettlementGrace) throw new Error('Hosted checkout payment confirmed after expiry.')
    const reusedBy = Object.values(safe.checkouts).find(item =>
      item.id !== id && item.payment && (item.payment.network === 'solana' ? item.payment.txHash === txHash : item.payment.txHash.toLowerCase() === txHash.toLowerCase())
    )
    if (reusedBy) throw new Error('Transaction is already linked to another hosted checkout.')
    if (record.payment && (selectedNetwork === 'solana' ? record.payment.txHash !== txHash : record.payment.txHash.toLowerCase() !== txHash.toLowerCase())) {
      throw new Error('Hosted checkout is already linked to another payment.')
    }
    if (record.payment?.network && record.payment.network !== selectedNetwork) {
      throw new Error('Hosted checkout is already linked to another payment network.')
    }
    newlyPaid = !record.payment
    const payerFees=input.payerFees?validatePayerCheckoutFees(amount,input.payerFees):undefined
    if(payerFees&&(record.feePayer!=='payer'||selectedNetwork!=='base'||(record.asset||'USDC')!=='USDC'||input.fees||record.settlement))throw Error('Payer fee evidence does not match checkout route.')
    if(record.feePayer==='payer'&&!record.payment&&!payerFees)throw Error('Verified payer fees are required.')
    if(record.payment&&payerFees&&JSON.stringify(record.payment.payerFees)!==JSON.stringify(payerFees))throw Error('Verified payer fees cannot change on replay.')
    const verifiedFees=input.fees||record.settlement?.fees
    if(record.feePayer==='merchant'&&!record.payment){if(!verifiedFees)throw Error('Verified merchant fees are required.');validateMerchantPaymentFees(amount,verifiedFees,6)}
    const payment: HostedCheckoutPayment = record.payment ?? {
      ...(payerFees?{payerFees}:{}),
      ...(verifiedFees?{fees:verifiedFees}:{}),
      status: record.settlement && record.payout?.status !== 'validated' && record.payout?.status !== 'settled' ? 'processing' : 'paid',
      referenceType,
      txHash,
      payer: selectedNetwork === 'solana' ? payer : getAddress(payer),
      amount,
      confirmedAt: new Date(confirmedAtMs).toISOString(),
      network: selectedNetwork as HostedCheckoutNetwork,
    }
    const paymentAttempts = updateCurrentPaymentAttempt(record, attempt => ({
      ...attempt,
      status: payment.status,
      network: payment.network ?? record.network,
      recipient: hostedCheckoutPaymentOption(record, payment.network ?? record.network)?.recipient ?? record.recipient,
      amount: payment.amount,
      referenceType: payment.referenceType,
      transaction: payment.txHash,
      payer: payment.payer,
      confirmedAt: payment.confirmedAt,
      ...(hostedCheckoutMode(record) === 'agentic' ? {
        receiptId: attempt.receiptId ?? `hpl_${attempt.id}`,
        receiptUrl: attempt.receiptUrl ?? `/pay/a/${encodeURIComponent(record.id)}?attempt=${encodeURIComponent(attempt.id)}`,
      } : {}),
      updatedAt: dependencies.now().toISOString(),
    }))
    result = { ...record, payment, paymentAttempts }
    let updated: CheckoutStore = { ...safe, checkouts: { ...safe.checkouts, [id]: result } }
    if (newlyPaid) updated = enqueueWebhook(updated, record.partnerId, payment.status === 'paid' ? 'payment.confirmed' : 'payment.processing', {
      checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
      status: payment.status,
      network: payment.network ?? record.network,
      amount: payment.amount,
      asset: record.asset || 'USDC',
      ...(record.pricing?{pricing:record.pricing}:{}),
      ...(record.settlement ? {settlementCurrency: developerSettlementCurrency(record.settlement.mode), settlementAmount: record.settlement.amountNgn} : {}),
      payer: payment.payer,
      ...(payment.referenceType === 'circle_gateway_transfer'
        ? { gatewayTransferId: payment.txHash }
        : { transactionHash: payment.txHash }),
      confirmedAt: payment.confirmedAt,
    }, dependencies.now())
    return updated
  })
  if (!result) throw new Error('Hosted checkout could not be updated.')
  await syncHostedCheckoutExecution(result as CheckoutRecord, dependencies.executions)
  if (newlyPaid) startWebhookDrain(dependencies)
  if(dependencies===defaults&&newlyPaid&&(result as CheckoutRecord).feePayer==='payer')void import('./marketplace/collection-observer.js').then(m=>m.wakeMarketplaceCollectionObserver()).catch(()=>{})
  return { ...(result as CheckoutRecord) }
}

export async function attachHostedCheckoutReceipt(input: {
  id: string
  txHash: string
  receiptId: string
  receiptUrl: string
}, dependencies: Dependencies = defaults) {
  const id = clean(input.id, 80)
  const txHash = clean(input.txHash, 88)
  const receiptId = clean(input.receiptId, 180)
  const receiptUrl = clean(input.receiptUrl, 240)
  if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(id)) throw new Error('Invalid hosted checkout id.')
  if (!txHash || !receiptId || !receiptUrl.startsWith('/receipt/')) throw new Error('Invalid hosted checkout receipt.')
  let result: CheckoutRecord | null = null
  await dependencies.mutate(STORE_KEY, current => {
    const safe = current ?? { checkouts: {}, idempotency: {} }
    const record = safe.checkouts[id]
    if (!record || !integrityValid(record, dependencies.signingSecret())) throw new Error('Hosted checkout is invalid.')
    const sameReference = (value?:string) => record.payment?.network === 'solana' ? value === txHash : value?.toLowerCase() === txHash.toLowerCase()
    if (!record.payment || !sameReference(record.payment.txHash)) throw new Error('Hosted checkout payment does not match this receipt.')
    const paymentAttempts = updateCurrentPaymentAttempt(record, attempt => {
      if (!sameReference(attempt.transaction)) throw new Error('Hosted checkout attempt does not match this receipt.')
      return { ...attempt, receiptId, receiptUrl, updatedAt: dependencies.now().toISOString() }
    })
    result = { ...record, paymentAttempts }
    return { ...safe, checkouts: { ...safe.checkouts, [id]: result } }
  })
  if (!result) throw new Error('Hosted checkout receipt could not be attached.')
  await syncHostedCheckoutExecution(result as CheckoutRecord, dependencies.executions)
  return { ...(result as CheckoutRecord) }
}

export async function beginHostedCheckoutAgenticAttempt(input: {
  id: string
  signatureHash: string
  nonce: string
  payer: string
  network: string
  startedAt: string
}, dependencies: Dependencies = defaults) {
  const id = clean(input.id, 80)
  const signatureHash = clean(input.signatureHash, 64).toLowerCase()
  const nonce = clean(input.nonce, 80).toLowerCase()
  const payer = clean(input.payer, 80)
  const network = clean(input.network, 20).toLowerCase()
  const startedAtMs = Date.parse(input.startedAt)
  if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(id)) throw new Error('Invalid hosted checkout id.')
  if (!/^[a-f0-9]{64}$/.test(signatureHash)) throw new Error('Invalid agent payment signature hash.')
  if (!/^0x[a-f0-9]{64}$/.test(nonce)) throw new Error('Invalid agent payment nonce.')
  if (!isAddress(payer)) throw new Error('Invalid agent payment payer.')
  if (!NETWORKS.has(network)) throw new Error('Invalid agent payment network.')
  if (!Number.isFinite(startedAtMs)) throw new Error('Invalid agent payment start time.')
  const secret = dependencies.signingSecret()
  if (!dependencies.hasStore() || secret.length < 32) throw new Error('Hosted checkout storage is unavailable.')
  let result: CheckoutRecord | null = null
  await dependencies.mutate(STORE_KEY, current => {
    const safe = current ?? { checkouts: {}, idempotency: {} }
    const record = safe.checkouts[id]
    if (!record || !integrityValid(record, secret)) throw new Error('Hosted checkout is invalid.')
    if (hostedCheckoutMode(record) !== 'agentic' || record.kind !== 'service' || record.flexible || record.settlement) throw new Error('Hosted checkout is not eligible for agentic payment.')
    if (!hostedCheckoutPaymentOption(record, network)) throw new Error('Agent payment network is invalid.')
    if (startedAtMs < Date.parse(record.createdAt) || startedAtMs > Date.parse(record.expiresAt)) throw new Error('Agent payment started outside the checkout window.')
    const attempt: HostedCheckoutAgenticAttempt = {
      signatureHash,
      nonce,
      payer: getAddress(payer),
      network: network as HostedCheckoutNetwork,
      startedAt: new Date(startedAtMs).toISOString(),
    }
    // Reconcile every saved attempt before accepting another one. Keep a wider
    // bounded journal to tolerate delayed Circle transfer indexing without
    // allowing unbounded attacker-controlled growth in the durable record.
    const attempts = [...(record.agenticAttempts ?? []).filter(item => item.signatureHash !== signatureHash), attempt].slice(-20)
    const paymentAttempts = updateCurrentPaymentAttempt(record, item => ({ ...item, updatedAt: dependencies.now().toISOString() }))
    result = { ...record, paymentAttempts, agenticAttempts: attempts }
    return { ...safe, checkouts: { ...safe.checkouts, [id]: result } }
  })
  if (!result) throw new Error('Agent payment attempt could not be recorded.')
  return { ...(result as CheckoutRecord) }
}

export async function markHostedCheckoutNairaPayout(input: { intentId: string; status: string }, dependencies: Dependencies = defaults) {
  const intentId = clean(input.intentId, 80)
  const status = clean(input.status, 30).toLowerCase()
  if (!intentId || !status) return null
  let result: CheckoutRecord | null = null
  let newlyDelivered = false
  let newlyFailed = false
  const delivered = status === 'validated' || status === 'settled'
  const failed = status === 'refunded' || status === 'expired'
  await dependencies.mutate(STORE_KEY, current => {
    const safe = current ?? { checkouts: {}, idempotency: {} }
    const record = Object.values(safe.checkouts).find(item => item.settlement?.intentId === intentId)
    if (!record || !integrityValid(record, dependencies.signingSecret())) return safe
    const alreadyPaid = record.payment?.status === 'paid'
    newlyDelivered = delivered && !alreadyPaid
    newlyFailed = failed && Boolean(record.payment) && record.payment?.status !== 'failed' && !alreadyPaid
    const nextPaymentStatus = alreadyPaid || delivered ? 'paid' : failed ? 'failed' : 'processing'
    result = {
      ...record,
      payout: {
        status,
        ...(record.payout?.deliveredAt ? { deliveredAt: record.payout.deliveredAt } : delivered ? { deliveredAt: dependencies.now().toISOString() } : {}),
      },
      ...(record.payment ? { payment: { ...record.payment, status: nextPaymentStatus } } : {}),
      paymentAttempts: updateCurrentPaymentAttempt(record, attempt => ({
        ...attempt,
        status: nextPaymentStatus,
        updatedAt: dependencies.now().toISOString(),
      })),
    }
    let updated: CheckoutStore = { ...safe, checkouts: { ...safe.checkouts, [record.id]: result } }
    if (newlyDelivered) updated = enqueueWebhook(updated, record.partnerId, 'payment.confirmed', {
      checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
      status: 'paid',
      pricing:record.pricing,
      settlementCurrency: record.settlement ? developerSettlementCurrency(record.settlement.mode) : undefined,
      settlementAmount: record.settlement?.amountNgn,
      providerStatus: status,
      transactionHash: record.payment?.txHash,
      confirmedAt: (result as CheckoutRecord).payout?.deliveredAt,
    }, dependencies.now())
    if (newlyFailed) updated = enqueueWebhook(updated, record.partnerId, 'payment.failed', {
      checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
      status: 'failed',
      pricing:record.pricing,
      settlementCurrency: record.settlement ? developerSettlementCurrency(record.settlement.mode) : undefined,
      settlementStatus: status,
      amount: record.payment?.amount,
      transactionHash: record.payment?.txHash,
    }, dependencies.now())
    return updated
  })
  if (newlyDelivered || newlyFailed) startWebhookDrain(dependencies)
  if (result) await syncHostedCheckoutExecution(result as CheckoutRecord, dependencies.executions)
  return result
}

function normalizedOrigin(value: string) {
  try {
    const url = new URL(value)
    const localHttp = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1')
    return url.protocol === 'https:' || localHttp ? url.origin : ''
  } catch {
    return ''
  }
}

function normalizePositiveUsdc(value: unknown) {
  const normalized = clean(value, 40)
  if (!/^\d+(?:\.\d{1,6})?$/.test(normalized)) return ''
  const [whole, fraction = ''] = normalized.split('.')
  const units = BigInt(`${whole}${fraction.padEnd(6, '0')}`)
  return units > 0n ? formatUnits(units, 6) : ''
}

const HOSTED_CHECKOUT_WINDOW_MS = 24 * 60 * 60_000

function hostedCheckoutDailyLimitUnits() {
  const normalized = normalizePositiveUsdc(process.env.HOSTED_CHECKOUT_DAILY_USDC || '500000')
  if (!normalized) throw new Error('HOSTED_CHECKOUT_DAILY_USDC must be a positive USDC amount.')
  const [whole, fraction = ''] = normalized.split('.')
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
}

function hostedCheckoutAmountUnits(value: string) {
  const normalized = normalizePositiveUsdc(value)
  if (!normalized) return 0n
  const [whole, fraction = ''] = normalized.split('.')
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
}

function reservedCheckoutUnits(store: CheckoutStore, partnerId: string, nowMs: number) {
  const windowStart = nowMs - HOSTED_CHECKOUT_WINDOW_MS
  return Object.values(store.checkouts).reduce((total, record) => {
    if (record.partnerId !== partnerId || record.flexible || isLocalSettlement(record.settlement?.mode)) return total
    const confirmedAt = Date.parse(record.payment?.confirmedAt ?? '')
    if (Number.isFinite(confirmedAt)) return confirmedAt >= windowStart ? total + hostedCheckoutAmountUnits(record.payment?.amount ?? record.amount) : total
    const createdAt = Date.parse(record.createdAt)
    const expiresAt = Date.parse(record.expiresAt)
    return createdAt >= windowStart && expiresAt > nowMs ? total + hostedCheckoutAmountUnits(record.amount) : total
  }, 0n)
}

function checkoutCapacityError() {
  return Object.assign(new Error('This project has reached its 24-hour USDC checkout capacity.'), { status: 409, code: 'HOSTED_CHECKOUT_DAILY_CAPACITY' })
}

function pruneCheckoutStore(store: CheckoutStore, nowMs: number) {
  const retained = Object.values(store.checkouts)
    .filter(record => Date.parse(record.expiresAt) >= nowMs - CHECKOUT_RETENTION_MS)
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
    .slice(-MAX_CHECKOUT_RECORDS)
  const retainedIds = new Set(retained.map(record => record.id))
  const activeWebhookEvents = (store.outbox ?? []).filter(item => item.status === 'pending' || item.status === 'delivering')
  const terminalWebhookEvents = (store.outbox ?? [])
    .filter(item => item.status === 'delivered' || item.status === 'dead')
    .filter(item => Date.parse(item.deliveredAt ?? item.deadAt ?? item.createdAt) >= nowMs - WEBHOOK_EVENT_RETENTION_MS)
    .sort((left, right) => Date.parse(left.deliveredAt ?? left.deadAt ?? left.createdAt) - Date.parse(right.deliveredAt ?? right.deadAt ?? right.createdAt))
    .slice(-MAX_TERMINAL_WEBHOOK_EVENTS)
  return {
    checkouts: Object.fromEntries(retained.map(record => [record.id, record])),
    idempotency: Object.fromEntries(Object.entries(store.idempotency).filter(([, id]) => retainedIds.has(id))),
    outbox: [...activeWebhookEvents, ...terminalWebhookEvents],
  }
}

function checkoutRequestHash(input: {
  currency?:string
  partnerId: string
  kind: string
  merchantName: string
  brandImageUrl?: string
  title: string
  description: string
  amount: string
  flexible: boolean
  asset?: 'USDC' | 'USDT'
  network: string
  recipient: string
  paymentOptions?: HostedCheckoutPaymentOption[]
  memo: string
  returnUrl: string
  expiresInMinutes: number
  checkoutMode: HostedCheckoutMode
  agenticType?: HostedCheckoutAgenticType
}) {
  const fields: unknown[] = [
    input.partnerId,
    input.kind,
    input.merchantName,
    input.title,
    input.description,
    input.amount,
    input.flexible,
    input.network,
    input.recipient,
    input.memo,
    input.returnUrl,
    input.expiresInMinutes,
    input.checkoutMode,
    input.agenticType ?? '',
  ]
  if (input.paymentOptions !== undefined) {
    fields.push(input.paymentOptions.map(option => [option.network, option.recipient]))
  }
  if(input.currency)fields.push(['currency',input.currency])
  if(input.asset !== undefined) fields.push(['asset',input.asset])
  if (input.brandImageUrl !== undefined) fields.push(input.brandImageUrl)
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

function validRecipient(network: string, recipient: string) {
  if(network === 'solana') return isValidSolanaAddress(recipient)
  return NETWORKS.has(network) && isAddress(recipient) && recipient.toLowerCase() !== '0x0000000000000000000000000000000000000000'
}

function validCheckoutRouting(record: Pick<CheckoutRecord, 'network' | 'recipient' | 'paymentOptions'>) {
  if (!validRecipient(record.network, record.recipient)) return false
  if (record.paymentOptions === undefined) return true
  if (!Array.isArray(record.paymentOptions) || record.paymentOptions.length < 1 || record.paymentOptions.length > NETWORKS.size) return false
  const networks = new Set<string>()
  for (const option of record.paymentOptions) {
    if (!option || !validRecipient(option.network, option.recipient) || networks.has(option.network)) return false
    networks.add(option.network)
  }
  return record.paymentOptions.some(option => option.network === record.network && option.recipient === record.recipient)
}

function normalizeRequestedPaymentOptions(value: unknown) {
  if (value === undefined) return { options: undefined as HostedCheckoutPaymentOption[] | undefined, error: '' }
  if (!Array.isArray(value) || value.length < 1 || value.length > NETWORKS.size) {
    return { options: undefined, error: 'paymentOptions must contain one to six supported networks.' }
  }
  const options: HostedCheckoutPaymentOption[] = []
  const networks = new Set<string>()
  for (const item of value) {
    const network = clean((item as { network?: unknown })?.network, 20).toLowerCase()
    const rawRecipient = clean((item as { recipient?: unknown })?.recipient, 80)
    const recipient = isAddress(rawRecipient) ? getAddress(rawRecipient) : rawRecipient
    if (!validRecipient(network, recipient)) return { options: undefined, error: 'Every payment option requires a supported network and valid recipient.' }
    if (networks.has(network)) return { options: undefined, error: 'Each payment network can appear only once.' }
    networks.add(network)
    options.push({ network: network as HostedCheckoutNetwork, recipient })
  }
  return { options, error: '' }
}

function checkoutPaymentUrl(record: CheckoutRecord) {
  const stableDirectId = createHash('sha256').update(`hosted-checkout:${record.id}`).digest('hex')
  const attempt = hostedCheckoutPaymentAttempt(record)
  const selectedOption = attempt.network ? hostedCheckoutPaymentOption(record, attempt.network) : null
  const params = new URLSearchParams({
    src: isLocalSettlement(record.settlement?.mode) ? 'bank-receive' : record.kind === 'service' ? 'service' : 'partner',
    n: selectedOption?.network ?? record.network,
    m: record.memo,
    checkout: record.id,
    attempt: hostedCheckoutPaymentAttempt(record).id,
    id: `0x${stableDirectId}`,
  })
  if (record.settlement && isLocalSettlement(record.settlement.mode)) {
    params.set('hostedKind', record.kind)
    params.set('settlementMode', record.settlement.mode)
    params.set('fiat_currency', developerSettlementCurrency(record.settlement.mode))
    params.set('fx', developerSettlementCurrency(record.settlement.mode))
    params.set('settlement', 'instant_fiat')
    params.set('offramp', 'paycrest')
    params.set('intent', record.settlement.intentId)
    params.set('merchant', record.partnerId)
    params.set('ngn', record.settlement.amountNgn)
    params.set('bank', record.settlement.bankName)
    params.set('acct', `****${record.settlement.bankLast4}`)
    params.set('acctName', record.settlement.accountName)
  }
  if (record.kind === 'service') {
    params.set('merchantName', record.merchantName)
    if (record.brandImageUrl) params.set('merchantLogo', record.brandImageUrl)
    params.set('checkoutTitle', record.title)
    if (record.description) params.set('checkoutDescription', record.description)
  }
  if (record.providerFunding?.provider === 'polymarket') {
    params.set('brand', 'polymarket')
    params.set('pm', '1')
    params.set('bridge', 'polymarket')
    params.set('pmw', record.providerFunding.targetWallet)
    params.set('pmr', record.providerFunding.requestId)
    params.set('funding', record.merchantName)
  }
  if(record.asset === 'USDT') params.set('asset','USDT')
  if (record.flexible) params.set('f', '1')
  else params.set('a', record.amount)
  params.set('e', selectedOption?.recipient ?? record.recipient)
  const paymentOptions = hostedCheckoutPaymentOptions(record)
  if (paymentOptions.length > 1) params.set('multi', '1')
  for (const option of paymentOptions) params.set(option.network === 'solana' ? 's' : `e_${option.network}`, option.recipient)
  return `/pay?${params.toString()}`
}

export function hostedCheckoutAgentPaymentUrl(record: HostedCheckoutAttemptRecord & Pick<CheckoutRecord, 'kind' | 'flexible' | 'settlement'>) {
  if (hostedCheckoutMode(record) !== 'agentic' || record.kind !== 'service' || record.flexible || record.settlement) return ''
  return `/api/v2/checkouts/agent?id=${encodeURIComponent(record.id)}&attempt=${encodeURIComponent(hostedCheckoutPaymentAttempt(record).id)}`
}

export function hostedCheckoutAgentUiUrl(record: HostedCheckoutAttemptRecord & Pick<CheckoutRecord, 'kind' | 'flexible' | 'settlement'>) {
  return hostedCheckoutAgentPaymentUrl(record) ? `/pay/a/${encodeURIComponent(record.id)}?attempt=${encodeURIComponent(hostedCheckoutPaymentAttempt(record).id)}` : ''
}

function hostedCheckoutUiUrl(record: CheckoutRecord) {
  return hostedCheckoutMode(record) === 'agentic'
    ? hostedCheckoutAgentUiUrl(record)
    : `/pay/c/${encodeURIComponent(record.id)}?attempt=${encodeURIComponent(hostedCheckoutPaymentAttempt(record).id)}`
}

class ExpiredHostedCheckout extends Error {
  constructor(readonly details:{returnUrl?:string;merchantName?:string;brandImageUrl?:string}) {
    super('Checkout expired.')
  }
}

async function invokeCheckoutHandler(handler:(req:Request,res:Response)=>unknown,request:unknown):Promise<any> {
  let code=200,result:any
  const response={setHeader(){},status(value:number){code=value;return this},json(value:unknown){result=value;return this},sendStatus(value:number){code=value;return this}}
  await handler(request as Request,response as unknown as Response)
  if(code===410&&result?.error==='Checkout expired.')throw new ExpiredHostedCheckout({returnUrl:result.returnUrl,merchantName:result.merchantName,brandImageUrl:result.brandImageUrl})
  if(code>=400||!result?.ok)throw Error(result?.error||'Checkout could not be prepared.')
  return result
}

export function createHostedCheckoutsHandler(overrides: Partial<Dependencies> = {}) {
  const dependencies:Dependencies={...defaults,...overrides}
  return async function hostedCheckoutsHandler(req: Request, res: Response) {
    if(req.method==='GET'&&req.query?.purpose==='selection'){const {checkoutSelectionNavigation}=await import('./checkout-selection.js');return res.json({ok:true,selection:await checkoutSelectionNavigation(String(req.query.id||''))})}
    if(isCheckoutSelection(req.query?.id)||req.body?.paymentSelection==='stablecoins') {
      if(verifiedProviderRouting.has(req))return res.status(400).json({ok:false,error:'Account funding uses its fixed USDC checkout.'})
      try {assertLiveDeveloperRequest(req)}catch(error){return res.status(403).json({ok:false,error:(error as Error).message})}
      const selection=createCheckoutSelectionHandler(async(policy,record,recoverOnly)=>{
        if(recoverOnly){
          const stored=await dependencies.read(STORE_KEY)
          const childId=stored?.idempotency[policy.partnerId+':selection:'+record.id]
          const child=childId?stored?.checkouts[childId]:undefined
          if(!child||!integrityValid(child,dependencies.signingSecret())||child.partnerId!==policy.partnerId||child.settlement?.mode!=='ngn')throw Error('Payment preparation has not been confirmed. Try again to check its status, or return to the store for a new checkout.')
          return {checkoutId:child.id,checkoutUrl:hostedCheckoutUiUrl(child)}
        }
        const choice=record.choice!
        const selectedPolicy=checkoutSelectionChildPolicy(policy,record)
        const options={cashPayer:record.cashPayer,policy:async()=>selectedPolicy,expiryLimit:()=>Date.parse(record.expiresAt)}
        const handler=choice.network==='bsc'?createHostedBscCheckoutsHandler(options):choice.network==='xlayer'?createHostedStockCheckoutsHandler(options):createHostedCheckoutsHandler({...dependencies,...options})
        const body={kind:'service',checkoutMode:'human',asset:choice.asset,amount:record.amount,...(record.currency?{currency:record.currency}:{}),title:record.title,returnUrl:record.returnUrl,expiresInMinutes:15}
        return await invokeCheckoutHandler(handler,{method:'POST',headers:{'idempotency-key':'selection:'+record.id+(record.switchable&&!record.cashPayer?':'+choice.network+':'+choice.asset:'')},body,query:{}})
      })
      if(req.method==='GET'&&req.query?.purpose==='status') {
        const result=await invokeCheckoutHandler(selection,req).catch(error=>({ok:false,error:(error as Error).message}))
        if(!result.ok)return res.status(409).json(result)
        if(result.selectedCheckoutId){const child=await invokeCheckoutHandler(createHostedCheckoutsHandler(dependencies),checkoutChildStatusRequest(req,result.selectedCheckoutId)).catch(error=>({ok:false,error:(error as Error).message}));if(!child.ok)return res.status(409).json(child);return res.json({...child,...(result.settlementByMethod?{settlementByMethod:true}:{}),checkoutId:req.query.id,selectedCheckoutId:result.selectedCheckoutId,asset:child.asset||child.checkout?.asset,network:child.network||child.checkout?.network,settlementMode:child.settlementMode||result.settlementMode||'usdc'})}
        return res.json({...result,status:result.status||'pending',settlementMode:result.settlementMode||'usdc'})
      }
      if(req.method==='GET'){
        res.setHeader('Cache-Control','no-store')
        try{
          const result=await invokeCheckoutHandler(selection,req)
          if(!result.selectedCheckoutId)return res.json(result)
          const child=await invokeCheckoutHandler(createHostedCheckoutsHandler(dependencies),checkoutChildStatusRequest(req,result.selectedCheckoutId))
          const merged=checkoutSelectionPublicResult(result,child)
          if(merged.status==='expired')throw new ExpiredHostedCheckout({returnUrl:result.returnUrl,merchantName:result.checkout.merchantName,brandImageUrl:result.checkout.brandImageUrl})
          return res.json(merged)
        }catch(error){
          if(error instanceof ExpiredHostedCheckout)return res.status(410).json({ok:false,error:error.message,...error.details})
          return res.status(409).json({ok:false,error:(error as Error).message})}
      }
      return selection(req,res)
    }
    if (req.body?.rail === 'xlayer' && verifiedProviderRouting.has(req)) return res.status(400).json({ok:false,error:'Account funding does not support X Layer stock checkout.'})
    if(isBscCheckoutId(req.query?.id)||req.body?.rail==='bsc')return hostedBscCheckoutsHandler(req,res)
    if (isStockCheckoutId(req.query?.id) || req.body?.rail === 'xlayer') return hostedStockCheckoutsHandler(req, res)
    res.setHeader('Cache-Control', 'no-store')
    try {
      assertLiveDeveloperRequest(req)
    if (!dependencies.hasStore()) return res.status(503).json({ ok: false, error: 'Hosted checkout storage is unavailable.' })
    const secret = dependencies.signingSecret()
    if (secret.length < 32) return res.status(503).json({ ok: false, error: 'Hosted checkout signing is not configured.' })

    if (req.method === 'GET') {
      const id = clean(req.query?.id, 80)
      if (!/^chk_[a-zA-Z0-9]{8,40}$/.test(id)) return res.status(400).json({ ok: false, error: 'Invalid checkout id.' })
      const store = await dependencies.read(STORE_KEY)
      let record = store?.checkouts?.[id]
      if (!record) return res.status(404).json({ ok: false, error: 'Checkout not found.' })
      if (!integrityValid(record, secret)) return res.status(409).json({ ok: false, error: 'Checkout integrity verification failed.' })
      const requestedAttemptId = clean(req.query?.attempt, 80)
      if (requestedAttemptId && requestedAttemptId !== hostedCheckoutPaymentAttempt(record).id) {
        return res.status(409).json({ ok: false, error: 'Payment attempt does not match this checkout.' })
      }
      if (req.query?.purpose === 'status') {
        const policy = await dependencies.policy(req)
    if (policy && 'environment' in policy && policy.environment !== 'live') return res.status(403).json({ ok: false, error: 'This checkout route requires live credentials.' })
        if (!policy || policy.partnerId !== record.partnerId) return res.status(401).json({ ok: false, error: 'Valid partner API credentials are required.' })
      }
      if(record.payment?.status==='processing'&&record.settlement&&dependencies.refreshSettlement){
        await dependencies.refreshSettlement(record)
        const fresh=(await dependencies.read(STORE_KEY))?.checkouts[id]
        if(fresh&&integrityValid(fresh,secret)&&fresh.partnerId===record.partnerId&&hostedCheckoutPaymentAttempt(fresh).id===hostedCheckoutPaymentAttempt(record).id)record=fresh
      }
      if (req.query?.purpose === 'status') {
        const expired = dependencies.now().getTime() >= Date.parse(record.expiresAt)
        if (expired && !record.payment) await expireHostedCheckoutExecution(record, dependencies.executions)
        return res.json({
          ok: true,
          checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
          checkoutMode: hostedCheckoutMode(record),
          agenticType: record.agenticType,
          paymentAttempt: hostedCheckoutPaymentAttempt(record),
          status: record.payment?.status ?? (expired ? 'expired' : 'pending'),
          paymentStatus: record.payment?.status,
          settlementStatus: record.payout?.status,
          network: record.payment?.network ?? hostedCheckoutPaymentAttempt(record).network ?? record.network,
          asset: record.asset || 'USDC',
          amount: record.amount,
          availableNetworks: hostedCheckoutPaymentOptions(record).map(option => option.network),
          expiresAt: record.expiresAt,
          settlementMode: record.settlement?.mode ?? 'usdc',
          ...(record.pricing?{pricing:record.pricing}:{}),
      ...(record.settlement ? {settlementCurrency: developerSettlementCurrency(record.settlement.mode), settlementAmount: record.settlement.amountNgn} : {}),
          ...(record.payment ? { payment: record.payment } : {}),
        })
      }
      if (!record.payment && dependencies.now().getTime() >= Date.parse(record.expiresAt)) {
        await expireHostedCheckoutExecution(record, dependencies.executions)
        return res.status(410).json({ ok: false, error: 'Checkout expired.', merchantName:record.merchantName,brandImageUrl:record.brandImageUrl, ...(req.query?.purpose==='return'&&record.returnUrl?{returnUrl:record.returnUrl}:{}) })
      }
      return res.json({
        ok: true,
          checkout: {
            id: record.id,
            paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
            marketplaceCashOnly:record.marketplaceCashOnly,
            feePayer:record.feePayer,
            checkoutMode: hostedCheckoutMode(record),
            agenticType: record.agenticType,
          kind: record.kind,
          merchantName: record.merchantName,
          brandImageUrl: record.brandImageUrl,
          title: record.title,
          description: record.description,
          amount: record.amount,
          flexible: record.flexible,
          network: hostedCheckoutPaymentAttempt(record).network ?? record.network,
            asset: record.asset || 'USDC',
          availableNetworks: hostedCheckoutPaymentOptions(record).map(option => option.network),
          settlementMode: record.settlement?.mode ?? 'usdc',
          ...(record.pricing?{pricing:record.pricing}:{}),
      ...(record.settlement ? {settlementCurrency: developerSettlementCurrency(record.settlement.mode), settlementAmount: record.settlement.amountNgn} : {}),
          status: record.payment?.status ?? 'pending',
          settlementStatus: record.payout?.status,
            expiresAt: record.expiresAt,
            paymentAttempt: publicPaymentAttempt(record, req.query?.purpose === 'return'),
          },
          ...(hostedCheckoutMode(record) === 'human' ? { paymentUrl: checkoutPaymentUrl(record) } : {}),
          ...(hostedCheckoutAgentPaymentUrl(record) ? { agentPaymentUrl: hostedCheckoutAgentPaymentUrl(record) } : {}),
        ...(req.query?.purpose === 'return' && record.returnUrl ? { returnUrl: record.returnUrl } : {}),
      })
    }

    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' })
    if (req.query?.action === 'select-network') {
      try {
        const paymentAttempt = await selectHostedCheckoutPaymentNetwork({
          id: clean(req.query?.id, 80),
          attemptId: clean(req.query?.attempt, 80),
          network: clean(req.body?.network, 20),
        }, dependencies)
        return res.json({ ok: true, paymentAttempt: publicPaymentAttemptValue(paymentAttempt) })
      } catch (error) {
        return res.status(409).json({ ok: false, error: error instanceof Error ? error.message : 'Payment network could not be selected.' })
      }
    }
    const policy = await dependencies.policy(req)
    if (policy && 'environment' in policy && policy.environment !== 'live') return res.status(403).json({ ok: false, error: 'This checkout route requires live credentials.' })
    if (!policy) return res.status(401).json({ ok: false, error: 'Valid partner API credentials are required.' })
    if ('projectManaged' in policy && policy.settlementMode === 'ugx') return res.status(403).json({ok:false,error:'Uganda mobile money settlement is coming soon. New UGX checkouts are temporarily unavailable.'})
    const providerRouting = verifiedProviderRouting.get(req)
    if (!providerRouting && 'projectManaged' in policy && !policy.capabilities.includes('hosted_checkout')) {
      return res.status(403).json({ok:false,error:'Enable Checkout for this project before creating a checkout.'})
    }
    if (providerRouting && (!('projectManaged' in policy) || !policy.capabilities.includes(providerRouting.capability))) {
      return res.status(403).json({ ok: false, error: 'This API key is not enabled for the requested funding product.' })
    }

    if('projectManaged' in policy && policy.settlementMode==='usdc' && policy.checkoutDefaultNetwork==='bsc' && !providerRouting && req.body?.rail===undefined){
      const originalBody=req.body
      req.body={...originalBody,rail:'bsc',asset:originalBody?.asset??policy.bscCheckout?.assets[0]}
      try{return await hostedBscCheckoutsHandler(req,res)}finally{req.body=originalBody}
    }
    if('projectManaged' in policy && policy.settlementMode==='usdc' && policy.checkoutDefaultNetwork === 'xlayer' && !providerRouting && req.body?.rail === undefined) {
      const originalBody=req.body
      req.body={...originalBody,rail:'xlayer',asset:originalBody?.asset ?? policy.xlayerCheckout?.assets[0]}
      try{return await hostedStockCheckoutsHandler(req,res)}finally{req.body=originalBody}
    }
    const kind = clean(req.body?.kind, 40)
    // Stock checkout must not silently fall through to the USDC execution path.
    const asset = req.body?.asset === undefined ? 'USDC' : typeof req.body.asset === 'string' ? req.body.asset.trim().toUpperCase() : ''
    if (!['USDC','USDT'].includes(asset)) {
      return res.status(400).json({ ok: false, error: 'Choose a supported stablecoin. Stock checkout is not enabled.' })
    }
    const checkoutMode = (clean(req.body?.checkoutMode, 20).toLowerCase() || 'human') as HostedCheckoutMode
    const requestedAgenticType = clean(req.body?.agenticType, 40).toLowerCase()
    const agenticType = requestedAgenticType as HostedCheckoutAgenticType
    const merchantName = 'projectManaged' in policy ? policy.merchantName : clean(req.body?.merchantName, 80)
    const brandImageUrl = 'projectManaged' in policy ? policy.brandImageUrl : undefined
    const title = clean(req.body?.title, 100) || (kind === 'service' ? 'Service checkout' : 'Payment request')
    const description = clean(req.body?.description, 240)
    const ngnPrice=!providerRouting?validateCheckoutCurrency(req.body?.currency===undefined?{}:('projectManaged' in policy?policy:{}),req.body?.currency,req.body?.amount,req.body?.flexible===true):undefined
    let amount = ngnPrice??(req.body?.flexible === true ? '' : normalizePositiveUsdc(req.body?.amount))
    const flexible = req.body?.flexible === true
    const isNairaProject = !providerRouting && 'projectManaged' in policy && isLocalSettlement(policy.settlementMode)
    const requestedNetwork = clean(req.body?.network, 20).toLowerCase()
    const requestedRecipient = clean(req.body?.recipient, 80)
    if ('projectManaged' in policy && checkoutMode !== policy.checkoutMode) {
      return res.status(403).json({ ok: false, error: `This API key is restricted to ${policy.checkoutMode} checkout.` })
    }
    if ('projectManaged' in policy && (req.body?.recipient !== undefined || req.body?.paymentOptions !== undefined || (checkoutMode === 'human' && req.body?.network !== undefined))) {
      return res.status(400).json({ ok: false, error: 'Payment routing is managed in the developer dashboard.' })
    }
    const normalizedOptions = providerRouting
      ? { options: providerRouting.paymentOptions, error: '' }
      : 'projectManaged' in policy
      ? { options: policy.paymentOptions, error: '' }
      : normalizeRequestedPaymentOptions(req.body?.paymentOptions)
    if (normalizedOptions.error) return res.status(400).json({ ok: false, error: normalizedOptions.error })
    if(asset === 'USDT' && (checkoutMode !== 'human' || isNairaProject || providerRouting)) return res.status(400).json({ok:false,error:'USDT is available for human stablecoin checkout. Local settlement and Polymarket funding use USDC.'})
    const routingOptions = normalizedOptions.options?.filter(option=>acceptedCheckoutAssets(option.network,'projectManaged' in policy ? policy.acceptedAssets : undefined).includes(asset))
    if(routingOptions && !routingOptions.length) return res.status(400).json({ok:false,error:'This stablecoin is not accepted on an enabled settlement network.'})
    if (checkoutMode === 'agentic' && routingOptions && routingOptions.length > 1 && !requestedNetwork) {
      return res.status(400).json({ ok: false, error: 'Agentic checkout must select exactly one payment network.' })
    }
    if(requestedNetwork && clean(req.body?.defaultNetwork,20) && requestedNetwork !== clean(req.body?.defaultNetwork,20).toLowerCase()) return res.status(400).json({ok:false,error:'network must match defaultNetwork.'})
    const defaultNetwork = requestedNetwork || clean(req.body?.defaultNetwork, 20).toLowerCase() || providerRouting?.defaultNetwork || ('projectManaged' in policy ? policy.defaultNetwork : '') || routingOptions?.[0]?.network || ''
    const defaultOption = routingOptions?.find(option => option.network === defaultNetwork) ?? ('projectManaged' in policy ? routingOptions?.[0] : undefined)
    const network = routingOptions ? defaultOption?.network ?? '' : defaultNetwork
    const legacyRecipient = isAddress(requestedRecipient) ? getAddress(requestedRecipient) : requestedRecipient
    const recipient = routingOptions ? defaultOption?.recipient ?? '' : legacyRecipient
    const memo = clean(req.body?.memo, 90) || title
    const returnUrl = clean(req.body?.returnUrl, 300)
    const expiresInMinutes = Number(req.body?.expiresInMinutes ?? (checkoutMode==='human'?15:60))

    if (!KINDS.has(kind)) return res.status(400).json({ ok: false, error: 'Private beta supports usdc_request and service checkouts.' })
    if (checkoutMode !== 'human' && checkoutMode !== 'agentic') return res.status(400).json({ ok: false, error: 'checkoutMode must be human or agentic.' })
    if (checkoutMode === 'agentic' && !isAgentCheckoutNetwork(network)) return res.status(400).json({ ok: false, error: 'Agent checkout supports Base and Arc only.' })
    if (checkoutMode === 'agentic' && agenticType !== 'creator_earnings' && agenticType !== 'agent_treasury') return res.status(400).json({ ok: false, error: 'Agentic checkout requires agenticType creator_earnings or agent_treasury.' })
    if (checkoutMode === 'human' && requestedAgenticType) return res.status(400).json({ ok: false, error: 'agenticType is only valid for agentic checkout.' })
    if (checkoutMode === 'agentic' && (kind !== 'service' || flexible || isNairaProject)) return res.status(400).json({ ok: false, error: 'Agentic checkout requires a fixed USDC service payment.' })
    if (checkoutMode === 'agentic' && routingOptions && !routingOptions.some(option => option.network === network)) return res.status(400).json({ ok: false, error: 'Agentic checkout network is not enabled for this project.' })
    if (merchantName.length < 2) return res.status(400).json({ ok: false, error: 'merchantName is required.' })
    if(!acceptedCheckoutAssets(network,'projectManaged' in policy ? policy.acceptedAssets : undefined).includes(asset)) return res.status(400).json({ok:false,error:'This stablecoin is not accepted on the selected network.'})
    if (!NETWORKS.has(network)) return res.status(400).json({ ok: false, error: routingOptions ? 'defaultNetwork must match a payment option.' : 'Unsupported network.' })
    if (!validRecipient(network, recipient)) return res.status(400).json({ ok: false, error: 'Invalid recipient for the selected network.' })
    if (checkoutMode === 'human' && routingOptions && requestedNetwork && requestedNetwork !== network) return res.status(400).json({ ok: false, error: 'network must match defaultNetwork when paymentOptions are supplied.' })
    if (routingOptions && requestedRecipient && legacyRecipient !== recipient) return res.status(400).json({ ok: false, error: 'recipient must match the default payment option.' })
    if (!flexible && !amount) return res.status(400).json({ ok: false, error: 'Enter a positive USDC amount or set flexible to true.' })
    if (isNairaProject && flexible) return res.status(400).json({ ok: false, error: 'Local settlement currently requires a fixed USDC amount.' })
    const maximumExpiryMinutes = providerRouting?.capability === 'polymarket_funding' ? 2_880 : 1_440
    if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 5 || expiresInMinutes > maximumExpiryMinutes) return res.status(400).json({ ok: false, error: `expiresInMinutes must be a whole number between 5 and ${maximumExpiryMinutes}.` })
    if (returnUrl) {
      const origin = normalizedOrigin(returnUrl)
      if (!origin || !policy.allowedOrigins.includes(origin)) return res.status(400).json({ ok: false, error: 'returnUrl origin is not allowlisted for this partner.' })
    }
    if (kind === 'service' && !returnUrl) return res.status(400).json({ ok: false, error: 'Service checkouts require an allowlisted returnUrl.' })

    const idempotencyKey = clean(req.headers['idempotency-key'], 128)
    if (!/^[a-zA-Z0-9:_-]{16,128}$/.test(idempotencyKey)) return res.status(400).json({ ok: false, error: 'A valid Idempotency-Key header is required.' })

    const requestHash = checkoutRequestHash({
      ...(ngnPrice?{currency:'NGN'}:{}),
      partnerId: policy.partnerId,
      kind,
      merchantName,
      ...(brandImageUrl ? { brandImageUrl } : {}),
      title,
      description,
      amount: flexible ? '' : amount,
      ...(asset === 'USDT' ? {asset: 'USDT' as const} : {}),
      flexible,
      network,
      recipient,
      memo,
      returnUrl,
      expiresInMinutes,
      checkoutMode,
      ...(checkoutMode === 'agentic' ? { agenticType } : {}),
      ...(checkoutMode === 'human' && routingOptions ? { paymentOptions: routingOptions } : {}),
    })
    const existingStore = await dependencies.read(STORE_KEY)
    const existingId = existingStore?.idempotency?.[`${policy.partnerId}:${idempotencyKey}`]
    const existingRecord = existingId ? existingStore?.checkouts?.[existingId] : undefined
    if (existingRecord) {
      if (!integrityValid(existingRecord, secret)) return res.status(409).json({ ok: false, error: 'Checkout integrity verification failed.' })
      if (existingRecord.requestHash !== requestHash) return res.status(409).json({ ok: false, error: 'Idempotency-Key was already used for a different checkout request.' })
      await ensureHostedCheckoutExecution(existingRecord, dependencies.executions)
      return res.status(200).json({
        ok: true,
        replayed: true,
        checkoutId: existingRecord.id,
        paymentMethod:existingRecord.cashPayer?'cash_balance':'stablecoins',
        amount: existingRecord.amount,
        ...(existingRecord.pricing?{pricing:existingRecord.pricing}:{}),
        settlementMode: existingRecord.settlement?.mode ?? 'usdc',
        checkoutMode: hostedCheckoutMode(existingRecord),
        agenticType: existingRecord.agenticType,
        paymentAttemptId: hostedCheckoutPaymentAttempt(existingRecord).id,
        network: existingRecord.network,
        availableNetworks: hostedCheckoutPaymentOptions(existingRecord).map(option => option.network),
        checkoutUrl: hostedCheckoutUiUrl(existingRecord),
        ...(hostedCheckoutMode(existingRecord) === 'agentic' ? { agentPaymentUrl: hostedCheckoutAgentPaymentUrl(existingRecord) } : {}),
        expiresAt: existingRecord.expiresAt,
      })
    }
    if(!providerRouting&&req.body?.currency===undefined)validateCheckoutCurrency('projectManaged' in policy?policy:{},undefined,req.body?.amount,flexible)
    const pricing=ngnPrice?await (dependencies.quotePricing||quoteCheckoutPricing)(ngnPrice,asset):undefined
    if(pricing)amount=pricing.paymentAmount
    let createdId = isNairaProject ? dependencies.createId() : ''
    let replayed = false
    let idempotencyConflict = false
    const now = dependencies.now()
    if(dependencies.cashPayer&&(!isNairaProject||asset!=='USDC'||checkoutMode!=='human'||(policy as DeveloperCheckoutPolicy).nairaSettlement?.refundAddress.toLowerCase()!==dependencies.cashPayer.address.toLowerCase()))throw Error('Cash checkout routing is invalid.')
    const nairaOrder = isNairaProject
      ? await dependencies.prepareNaira(policy as DeveloperCheckoutPolicy, createdId, amount,undefined,pricing)
      : null
    const store = await dependencies.mutate(STORE_KEY, current => {
      const safe = pruneCheckoutStore(current ?? { checkouts: {}, idempotency: {} }, now.getTime())
      const replayId = safe.idempotency[`${policy.partnerId}:${idempotencyKey}`]
      if (replayId && safe.checkouts[replayId]) {
        createdId = replayId
        idempotencyConflict = safe.checkouts[replayId].requestHash !== requestHash
        replayed = true
        return safe
      }
      if (!isNairaProject && !flexible) {
        const requestedUnits = hostedCheckoutAmountUnits(amount)
        const dailyLimitUnits = hostedCheckoutDailyLimitUnits()
        if (requestedUnits > dailyLimitUnits || reservedCheckoutUnits(safe, policy.partnerId, now.getTime()) + requestedUnits > dailyLimitUnits) {
          throw checkoutCapacityError()
        }
      }
      if (!createdId) createdId = dependencies.createId()
      const routedNetwork = nairaOrder ? 'base' : network
      const routedRecipient = nairaOrder?.receiveAddress ?? recipient
      const hostedExpiry = Math.min(now.getTime() + expiresInMinutes * 60_000,dependencies.expiryLimit?.()??Infinity)
      const providerExpiry = nairaOrder?.validUntil ? Date.parse(nairaOrder.validUntil) : Number.POSITIVE_INFINITY
      const unsigned: Omit<CheckoutRecord, 'integrity'> = {
        ...(dependencies.cashPayer?{cashPayer:dependencies.cashPayer}:{}),
        id: createdId,
        environment: 'live',
        ...(pricing?{pricing}:{}),
        partnerId: policy.partnerId,
        kind: kind as CheckoutRecord['kind'],
        merchantName,
        ...(brandImageUrl ? { brandImageUrl } : {}),
        title,
        description,
        amount: flexible ? '' : nairaOrder?.payableUsdc ?? amount,
        ...(asset === 'USDT' ? {asset: 'USDT' as const} : {}),
        flexible,
        network: routedNetwork as CheckoutRecord['network'],
        ...((routedNetwork === 'arc' || routingOptions?.some(option => option.network === 'arc')) ? { arcMainnetChainId: 5042 as const } : {}),
        recipient: routedRecipient,
        memo,
        returnUrl,
        createdAt: now.toISOString(),
        expiresAt: new Date(Math.min(hostedExpiry, Number.isFinite(providerExpiry) ? providerExpiry : hostedExpiry)).toISOString(),
        requestHash,
        checkoutMode,
        ...(checkoutMode === 'human'&&!providerRouting&&(!nairaOrder||nairaOrder.fees)?{feePayer:'merchant' as const}:{}),
        ...(checkoutMode === 'agentic' ? { agenticType } : {}),
        ...(providerRouting ? { providerFunding: providerRouting.funding } : {}),
        ...(checkoutMode === 'human' && routingOptions && !nairaOrder ? { paymentOptions: routingOptions } : {}),
        ...(nairaOrder ? { settlement: {
          ...(nairaOrder.fees?{fees:nairaOrder.fees,netAmountNgn:nairaOrder.netAmountNgn}:{}),
          mode: (policy as DeveloperCheckoutPolicy).settlementMode as 'ngn' | 'ugx',
          provider: 'paycrest' as const,
          orderId: nairaOrder.orderId,
          intentId: nairaOrder.intentId,
          requestedUsdc: nairaOrder.requestedUsdc,
          amountNgn: nairaOrder.amountNgn,
          bankName: nairaOrder.bankName,
          bankLast4: nairaOrder.bankLast4,
          accountName: nairaOrder.accountName,
        } } : {}),
      }
      unsigned.paymentAttempts = [initialPaymentAttempt(unsigned)]
      const record: CheckoutRecord = { ...unsigned, integrity: sign(unsigned, secret) }
      const updated: CheckoutStore = {
        ...safe,
        checkouts: { ...safe.checkouts, [createdId]: record },
        idempotency: { ...safe.idempotency, [`${policy.partnerId}:${idempotencyKey}`]: createdId },
      }
      return enqueueWebhook(updated, record.partnerId, 'checkout.created', {
        checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
        status: 'pending',
        checkoutMode: hostedCheckoutMode(record),
        agenticType: record.agenticType,
        paymentAttemptId: hostedCheckoutPaymentAttempt(record).id,
        amount: record.amount,
        ...(record.pricing?{pricing:record.pricing}:{}),
        flexible: record.flexible,
        network: record.network,
        paymentPath: hostedCheckoutMode(record),
        expiresAt: record.expiresAt,
      }, now)
    })
    if (idempotencyConflict) return res.status(409).json({ ok: false, error: 'Idempotency-Key was already used for a different checkout request.' })
    const record = store.checkouts[createdId]
    await ensureHostedCheckoutExecution(record, dependencies.executions)
    if (!replayed) startWebhookDrain(dependencies)
    return res.status(replayed ? 200 : 201).json({
      ok: true,
      replayed,
      checkoutId: record.id,
      paymentMethod:record.marketplaceCashOnly||record.cashPayer?'cash_balance':'stablecoins',
      checkoutMode: hostedCheckoutMode(record),
      amount: record.amount,
      ...(record.pricing?{pricing:record.pricing}:{}),
      settlementMode: record.settlement?.mode ?? 'usdc',
      agenticType: record.agenticType,
      paymentAttemptId: hostedCheckoutPaymentAttempt(record).id,
      network: record.network,
      availableNetworks: hostedCheckoutPaymentOptions(record).map(option => option.network),
      checkoutUrl: hostedCheckoutUiUrl(record),
      ...(hostedCheckoutMode(record) === 'agentic' ? { agentPaymentUrl: hostedCheckoutAgentPaymentUrl(record) } : {}),
      expiresAt: record.expiresAt,
    })
    } catch (error) {
      console.error('[hosted-checkouts] request failed:', error instanceof Error ? error.message : String(error))
      const failure = error as Error & { status?: number; code?: string }
      if (failure.status && failure.status < 500) return res.status(failure.status).json({ ok: false, error: failure.message, code: failure.code })
      return res.status(503).json({ ok: false, error: 'Hosted checkout is temporarily unavailable.' })
    }
  }
}

const hostedCheckoutsHandler = createHostedCheckoutsHandler()

/** Internal Marketplace creation only. The caller supplies authenticated project
 * metadata and a verified holding address. No public handler calls this helper.
 * A failed binding leaves a retryable private draft and publishes no webhook/link.
 */
export async function createBoundMarketplaceHostedCheckout(input:{marketplaceCashOnly?:true;projectId:string;paymentId:string;amount:string;holdingAddress:string;holdingId:string;holdingRevision:string;merchantName:string;title:string;returnUrl:string;allowedOrigins:string[]},bind:(checkoutId:string)=>Promise<unknown>,overrides:Partial<Dependencies>={}){
 const d={...defaults,...overrides},secret=d.signingSecret()
 if(!d.hasStore()||secret.length<32)throw Error('Hosted checkout storage is unavailable.')
 for(const id of [input.projectId,input.paymentId,input.holdingId,input.holdingRevision])if(!/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{1,159}$/.test(id))throw Error('Invalid Marketplace checkout reference.')
 const amount=normalizePositiveUsdc(input.amount),recipient=isAddress(input.holdingAddress)?getAddress(input.holdingAddress):''
 if(!amount||!validRecipient('base',recipient))throw Error('Invalid Marketplace collection amount or holding address.')
 if(typeof input.merchantName!=='string'||input.merchantName.trim().length<2||input.merchantName.length>80||typeof input.title!=='string'||!input.title.trim()||input.title.length>100||typeof input.returnUrl!=='string'||input.returnUrl.length>300)throw Error('Invalid Marketplace checkout presentation.')
 if(input.returnUrl&&(!normalizedOrigin(input.returnUrl)||!input.allowedOrigins.includes(normalizedOrigin(input.returnUrl)!)))throw Error('Return URL origin is not allowlisted for this project.')
 const reference=createHash('sha256').update(JSON.stringify([input.projectId,input.paymentId])).digest('hex')
 const key=`marketplace:${reference}`,requestHash=createHash('sha256').update(JSON.stringify([input.projectId,input.paymentId,amount,recipient,input.holdingId,input.holdingRevision,input.merchantName,input.title,input.returnUrl,input.marketplaceCashOnly?'pocket-cash-v1':'payer-fees-v1'])).digest('hex')
 const now=d.now()
 const saved=await d.mutate(STORE_KEY,current=>{
  const s=current??{checkouts:{},idempotency:{}}
  const previous=s.idempotency[key]
  if(previous){const record=s.checkouts[previous];if(!record||!integrityValid(record,secret)||record.requestHash!==requestHash)throw Error('Marketplace checkout request conflicts with its existing draft.');return s}
  const requested=hostedCheckoutAmountUnits(amount),limit=hostedCheckoutDailyLimitUnits()
  if(requested>limit||reservedCheckoutUnits(s,input.projectId,now.getTime())+requested>limit)throw checkoutCapacityError()
  const id=d.createId()
  if(!/^chk_[a-zA-Z0-9]{8,40}$/.test(id)||s.checkouts[id])throw Error('Invalid or reused hosted checkout identity.')
  const unsigned:Omit<CheckoutRecord,'integrity'>={id,partnerId:input.projectId,kind:'usdc_request',environment:'live',merchantName:input.merchantName,title:input.title,description:'',amount,flexible:false,asset:'USDC',network:'base',recipient,paymentOptions:[{network:'base',recipient}],feePayer:'payer',...(input.marketplaceCashOnly?{marketplaceCashOnly:true as const}:{}),checkoutMode:'human',memo:input.paymentId,returnUrl:input.returnUrl,createdAt:now.toISOString(),expiresAt:new Date(now.getTime()+15*60_000).toISOString(),requestHash}
  unsigned.paymentAttempts=[initialPaymentAttempt(unsigned)]
  return {...s,checkouts:{...s.checkouts,[id]:{...unsigned,integrity:sign(unsigned,secret)}},idempotency:{...s.idempotency,[key]:id}}
 })
 const record=saved.checkouts[saved.idempotency[key]]
 if(!record.payment&&Date.parse(record.expiresAt)<=d.now().getTime())throw Error('Marketplace checkout expired; create a new order reference.')
 await bind(record.id)
 await ensureHostedCheckoutExecution(record,d.executions)
 // Enqueue only after binding. Atomic deduplication covers concurrent retries.
 await d.mutate(STORE_KEY,current=>{
  if(!current||current.checkouts[record.id]?.integrity!==record.integrity)throw Error('Marketplace checkout changed before publication.')
  if(current.outbox?.some(e=>e.event==='checkout.created'&&e.data.checkoutId===record.id))return current
  return enqueueWebhook(current,input.projectId,'checkout.created',{checkoutId:record.id,product:'marketplace_payments',paymentId:input.paymentId,status:'pending',checkoutMode:'human',amount:record.amount,network:'base',expiresAt:record.expiresAt},d.now())
 })
 startWebhookDrain(d)
 return {checkoutId:record.id,checkoutUrl:hostedCheckoutUiUrl(record),paymentId:input.paymentId,amount:record.amount,network:'base' as const,asset:'USDC' as const,expiresAt:record.expiresAt}
}

export async function createProviderRoutedHostedCheckout(
  req: Request,
  res: Response,
  routing: VerifiedProviderRouting,
) {
  verifiedProviderRouting.set(req, routing)
  try {
    return await hostedCheckoutsHandler(req, res)
  } finally {
    verifiedProviderRouting.delete(req)
  }
}

export default hostedCheckoutsHandler

/** Verified paid records for personal activity, including confirmation after session expiry. */
export async function readPaidHostedCheckoutActivity(wallets:string[]) {
 if(!wallets.length||!defaults.hasStore())return []
 const store=await defaults.read(STORE_KEY),secret=defaults.signingSecret()
 if(secret.length<32)return []
 return Object.values(store?.checkouts||{}).filter(record=>{
  const p=record.payment;if(!p||record.providerFunding)return false
  const network=p.network||record.network,match=(a:string)=>wallets.some(w=>network==='solana'?w===a:w.toLowerCase()===a.toLowerCase())
  const recipient=hostedCheckoutPaymentOption(record,network)?.recipient||record.recipient
  return (match(p.payer)||!record.settlement&&match(recipient))&&integrityValid(record,secret)
 })
}
