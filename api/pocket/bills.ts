import {readBillCountryLimits} from './bill-country-limits.js'
import {billAsset, billToken, usdtBillsAllowed, usdtBillsCanaryQuoteAllowed} from './bills-asset.js'
import {billDestination,normalizeInternationalBillPhone,billLocalCurrency,isInternationalBillCountry,type PocketBillCountry} from '../../src/pocket/lib/pocketBillCountry.js'
import {internationalOperator,priceInternationalBill,type InternationalBill} from '../vtpass-international.js'
import { randomUUID } from 'node:crypto'
import type { Request, Response } from 'express'
import { circleLinkKey, readCircleLink, verifiedPrivyUser, type VerifiedLinkUser } from '../privy-circle-link.js'
import { createPocketFxQuoteReader, type PocketFxQuote } from './fx-quote.js'
import { verifyEvmUsdcTransfer } from '../usdc-transfer-verify.js'
import {
  VtpassClientError,
  createVtpassClient,
  type VtpassTransactionResult,
} from '../vtpass-client.js'
import { readVtpassPhase0Config, type VtpassPhase0Config } from '../vtpass-config.js'
import {
  PocketBillsStoreError,
  POCKET_BILLS_CONFIRMATION_GRACE_MS,
  createPocketBillsStore,
  publicPocketBillsIntent,
  type PocketBillsIntent,
} from './bills-store.js'
import { isPocketIdempotencyKey, type PocketErrorCode } from '../../src/pocket/lib/pocketSchemas.js'
import { paymentExecutionRepository, type PaymentExecutionIntent, type PaymentExecutionRepository } from './payment-execution-intents.js'

type VtpassClient = ReturnType<typeof createVtpassClient>
type BillsStore = ReturnType<typeof createPocketBillsStore>

const POCKET_BILLS_QUOTE_LIFETIME_MS = 5 * 60_000

type BillsDependencies = {
  config: VtpassPhase0Config
  verifyUser(req: Request): Promise<VerifiedLinkUser>
  readPayerWallet(ownerId: string): Promise<string>
  store: BillsStore
  provider: VtpassClient
  readFxQuote(amount?: string, asset?: 'USDC' | 'USDT'): Promise<PocketFxQuote>
  verifyTransfer(input: Parameters<typeof verifyEvmUsdcTransfer>[0]): ReturnType<typeof verifyEvmUsdcTransfer>
  now(): number
  requestId(): string
  executions: PaymentExecutionRepository
}

function cleanText(value: unknown, max = 180) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function normalizeNigerianPhone(value: unknown) {
  let phone = cleanText(value, 30).replace(/[\s()-]/g, '')
  if (phone.startsWith('+234')) phone = `0${phone.slice(4)}`
  else if (phone.startsWith('234') && phone.length === 13) phone = `0${phone.slice(3)}`
  return /^0\d{10}$/.test(phone) ? phone : ''
}

function normalizeDataRecipient(value: unknown, serviceId: string, environment: VtpassPhase0Config['environment']) {
  const recipient = cleanText(value, 30).replace(/\D/g, '')
  if (environment === 'sandbox') {
    const expected = serviceId === 'spectranet' ? '1212121212' : '08011111111'
    return recipient === expected ? recipient : ''
  }
  return normalizeNigerianPhone(value)
}

type BillsCategory = 'airtime' | 'data' | 'tv' | 'electricity'
const SUPPORTED_DATA_SERVICE_IDS = new Set(['mtn-data', 'airtel-data', 'glo-data', 'etisalat-data'])
const DIRECT_TV_SERVICE_IDS = new Set(['showmax'])

function tvRequiresCustomerVerification(serviceId: string) {
  return !DIRECT_TV_SERVICE_IDS.has(serviceId.toLowerCase())
}

function normalizeCategory(value: unknown): BillsCategory {
  const category = cleanText(value, 20).toLowerCase()
  return category === 'data' || category === 'tv' || category === 'electricity' ? category : 'airtime'
}

function categoryLabel(category: BillsCategory) {
  return category === 'tv' ? 'TV' : category === 'electricity' ? 'Electricity' : category === 'data' ? 'Data' : 'Airtime'
}

function normalizeBillerCode(value: unknown, category: 'tv' | 'electricity') {
  const code = cleanText(value, 24).replace(/\D/g, '')
  return /^\d{8,15}$/.test(code) ? code : ''
}

async function servicesForCategory(provider: VtpassClient, category: BillsCategory, country: PocketBillCountry = 'NG') {
  if (country !== 'NG') {
    if (category !== 'airtime' && category !== 'data') throw new PocketBillsStoreError('BILLS_COUNTRY_UNAVAILABLE','Only airtime and mobile data are currently available outside Nigeria.',400)
    return provider.listInternationalOperators(country, category === 'data' ? '4' : '1')
  }
  if (category === 'data') {
    const services = await provider.listDataServices()
    return services.filter(service => SUPPORTED_DATA_SERVICE_IDS.has(service.serviceId.toLowerCase()))
  }
  if (category === 'tv') return provider.listTvServices()
  if (category === 'electricity') return provider.listElectricityServices()
  return provider.listAirtimeServices()
}

function canonicalNgn(value: unknown) {
  const raw = cleanText(value, 30)
  if (!/^\d+(?:\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) return ''
  const [whole, fraction = ''] = raw
    .split('.')
  const cleanWhole = whole.replace(/^0+(?=\d)/, '') || '0'
  const cleanFraction = fraction.padEnd(2, '0').slice(0, 2)
  return `${cleanWhole}.${cleanFraction}`
}

function usdcForNgn(amountNgn: string, rate: number) {
  const amount = Number(amountNgn)
  if (!Number.isFinite(amount) || !Number.isFinite(rate) || amount <= 0 || rate <= 0) {
    throw new PocketBillsStoreError('BILLS_INVALID_QUOTE', 'Could not calculate a valid USDC quote.', 503)
  }
  const units = Math.ceil((amount / rate) * 1_000_000)
  if (!Number.isSafeInteger(units) || units <= 0) throw new PocketBillsStoreError('BILLS_INVALID_QUOTE', 'Could not calculate a valid USDC quote.', 503)
  const whole = Math.floor(units / 1_000_000)
  const fraction = String(units % 1_000_000).padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : String(whole)
}

async function assertProviderReserve(dependencies: BillsDependencies, amountNgn: string) {
  const reserve = dependencies.config.minimumProviderBalanceNgn
  if (reserve === null) throw new PocketBillsStoreError('BILLS_POLICY_NOT_READY', 'Bill-payment reserve policy is not configured.', 503)
  const balance = await dependencies.provider.getWalletBalance()
  if (balance < Number(amountNgn) + reserve) {
    throw new PocketBillsStoreError('BILLS_PROVIDER_RESERVE_LOW', 'Bill payments are temporarily unavailable.', 503)
  }
  return balance
}

function paymentVerificationError(error: unknown) {
  const message = error instanceof Error ? error.message : 'On-chain payment could not be verified.'
  if (/not found yet|not finalized yet|RPC returned no result for eth_getTransactionReceipt|confirmation block|confirmation time|RPC HTTP 429|RPC HTTP 5\d\d/i.test(message)) {
    return new PocketBillsStoreError('BILLS_PAYMENT_PENDING', 'Payment confirmation is still pending. Try again shortly.', 409)
  }
  if (/PRIVATE_RPC_URL|RPC /i.test(message)) {
    return new PocketBillsStoreError('BILLS_PAYMENT_VERIFIER_UNAVAILABLE', 'Payment verification is temporarily unavailable.', 503)
  }
  return new PocketBillsStoreError('BILLS_PAYMENT_INVALID', message, 409)
}

function syntheticPending(intent: PocketBillsIntent, description: string): VtpassTransactionResult {
  return {
    status: 'pending',
    providerCode: '',
    providerStatus: 'pending',
    responseDescription: description,
    requestId: intent.requestId,
    transactionId: '',
    productName: intent.serviceName,
    recipient: intent.phone,
    amountNgn: Number(intent.amountNgn),
    purchasedCode: '',
    retryable: true,
    requeryRequired: true,
  }
}

function syntheticFailed(intent: PocketBillsIntent, error: VtpassClientError): VtpassTransactionResult {
  return {
    status: 'failed',
    providerCode: error.providerCode,
    providerStatus: 'failed',
    responseDescription: error.message,
    requestId: intent.requestId,
    transactionId: '',
    productName: intent.serviceName,
    recipient: intent.phone,
    amountNgn: Number(intent.amountNgn),
    purchasedCode: '',
    retryable: error.retryable,
    requeryRequired: false,
  }
}

function publicBillIntent(intent: PocketBillsIntent, execution?: PaymentExecutionIntent) {
  return {
    ...publicPocketBillsIntent(intent),
    executionId: execution?.id || '',
    executionState: execution?.state || '',
  }
}

export async function syncBillExecution(dependencies: BillsDependencies, intent: PocketBillsIntent) {
  let execution = await dependencies.executions.findByResource(intent.ownerId, intent.id, 'bill_payment')
  if (!execution) {
    const created = await dependencies.executions.create({
      ownerId: intent.ownerId,
      idempotencyKey: intent.idempotencyKey,
      kind: 'bill_payment',
      amount: intent.amountUsdc,
      ...(billAsset(intent.asset) === 'USDT' ? {token:{chainId:8453 as const,address:billToken(intent.asset).address,symbol:'USDT',decimals:6}} : {}),
      sourceNetwork: 'base',
      settlementNetwork: 'base',
      destinationType: 'bill_provider',
      metadata: { category: intent.category, serviceId: intent.serviceId },
    })
    execution = created.intent
    if (!execution.resourceId) {
      execution = await dependencies.executions.update({
        ownerId: intent.ownerId,
        intentId: execution.id,
        resourceId: intent.id,
        providerReference: intent.requestId,
      })
    }
  }

  const reference = { providerReference: intent.requestId, transactionHash: intent.txHash || intent.submittedTxHash || '' }
  const afterAuthorization = intent.state !== 'quoted'
  const afterPayment = ['payment_confirmed', 'vending', 'pending', 'delivered', 'provider_failed_unverified', 'refund_pending', 'refund_eligible', 'refunding', 'refund_submitted', 'refunded', 'needs_review'].includes(intent.state)
  const processing = ['vending', 'pending', 'provider_failed_unverified', 'refund_pending', 'refund_eligible', 'refunding', 'refund_submitted'].includes(intent.state)

  if (afterAuthorization && execution.state === 'prepared') {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'authorized', expectedState: execution.state, ...reference })
  }
  if ((afterPayment || intent.submittedTxHash) && execution.state === 'authorized') {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'submitted', expectedState: execution.state, ...reference })
  }
  if (processing && (execution.state === 'submitted' || execution.state === 'needs_review')) {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'processing', expectedState: execution.state, ...reference })
  }
  if (intent.state === 'delivered' && ['submitted', 'processing', 'needs_review'].includes(execution.state)) {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'completed', expectedState: execution.state, ...reference })
  } else if (intent.state === 'refunded' && !['completed', 'failed', 'expired'].includes(execution.state)) {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'failed', failureCode: 'PROVIDER_REFUNDED', ...reference })
  } else if (intent.state === 'failed' && !['completed', 'failed', 'expired'].includes(execution.state)) {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'failed', failureCode: 'BILL_PAYMENT_FAILED', ...reference })
  } else if (intent.state === 'needs_review' && !['completed', 'failed', 'expired', 'needs_review'].includes(execution.state)) {
    execution = await dependencies.executions.update({ ownerId: intent.ownerId, intentId: execution.id, state: 'needs_review', failureCode: 'BILL_PAYMENT_NEEDS_REVIEW', ...reference })
  }
  return execution
}

function mapError(error: unknown): { status: number; code: PocketErrorCode; message: string; retryable: boolean } {
  if (error instanceof PocketBillsStoreError) {
    const code: PocketErrorCode = error.code === 'BILLS_PAYMENT_PENDING' || error.code === 'BILLS_WALLET_NOT_LINKED'
      ? 'CONFIRMATION_REQUIRED'
      : error.status === 401
      ? 'AUTH_REQUIRED'
      : error.status === 403
        ? 'FORBIDDEN'
        : error.code.includes('IDEMPOTENCY') || error.code.includes('REUSED')
          ? 'DUPLICATE_REQUEST'
          : error.status === 404
            ? 'RESOURCE_NOT_FOUND'
            : error.status === 409
              ? 'VERSION_CONFLICT'
              : error.status >= 500
                ? 'PROVIDER_UNAVAILABLE'
                : 'VALIDATION_FAILED'
    return { status: error.status, code, message: error.message, retryable: error.code === 'BILLS_PAYMENT_PENDING' || error.status >= 500 }
  }
  if (error instanceof VtpassClientError) {
    return {
      status: error.status,
      code: error.code === 'VTPASS_ACCESS_DENIED' ? 'FORBIDDEN' : error.status < 500 && /^(VTPASS_INVALID_|VTPASS_CUSTOMER_NOT_VERIFIED)/.test(error.code) ? 'VALIDATION_FAILED' : 'PROVIDER_UNAVAILABLE',
      message: error.message,
      retryable: error.retryable,
    }
  }
  const normalized = error as Error & { status?: number }
  if (normalized?.status === 401) return { status: 401, code: 'AUTH_REQUIRED', message: normalized.message, retryable: false }
  if (normalized?.status === 403) return { status: 403, code: 'FORBIDDEN', message: normalized.message, retryable: false }
  const status = normalized?.status ?? 500
  return {
    status,
    code: 'ACTION_FAILED',
    message: status >= 500 ? 'Bills are temporarily unavailable. Please try again shortly.' : normalized?.message || 'Bill payment failed.',
    retryable: status >= 500,
  }
}

function createResponder(req: Request, res: Response, requestId: string) {
  const rawIdempotencyKey = cleanText(req.headers['idempotency-key'], 128)
  return {
    success(data: unknown, status: 'processing' | 'completed' = 'completed') {
      return res.json({
        ok: true,
        requestId,
        idempotencyKey: isPocketIdempotencyKey(rawIdempotencyKey) ? rawIdempotencyKey : 'pocket:bills:read-request',
        status,
        data,
      })
    },
    fail(error: unknown, field?: string) {
      const mapped = mapError(error)
      const reason = error instanceof PocketBillsStoreError || error instanceof VtpassClientError ? error.code : undefined
      if (!field && reason && /^(VTPASS_CUSTOMER_NOT_VERIFIED|VTPASS_INVALID_ACCOUNT)$/.test(reason)) field = 'billersCode'
      return res.status(mapped.status).json({
        ok: false,
        requestId,
        idempotencyKey: isPocketIdempotencyKey(rawIdempotencyKey) ? rawIdempotencyKey : 'pocket:bills:invalid-request',
        status: 'failed',
        error: { code: mapped.code, message: mapped.message.slice(0, 220), retryable: mapped.retryable, ...(reason ? { reason } : {}), ...(field ? { field } : {}) },
      })
    },
  }
}

export function createPocketBillsQuoteHandler(dependencies: BillsDependencies) {
  return async function pocketBillsQuoteHandler(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store')
    const requestId = dependencies.requestId()
    const respond = createResponder(req, res, requestId)
    if (req.method !== 'POST') return respond.fail(new PocketBillsStoreError('BILLS_METHOD_NOT_ALLOWED', 'Method not allowed.', 405))
    const idempotencyKey = cleanText(req.headers['idempotency-key'], 128)
    if (!isPocketIdempotencyKey(idempotencyKey)) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_IDEMPOTENCY_KEY', 'A valid Idempotency-Key header is required.'), 'idempotencyKey')
    if (!dependencies.config.canVend) return respond.fail(new PocketBillsStoreError('BILLS_DISABLED', 'Bill payments are not enabled on this server.', 503))

    try {
      const identity = await dependencies.verifyUser(req)
      await dependencies.store.consumeMutationLimit({ ownerId: identity.userId, action: 'quote', windowMs: 60_000, max: 12 })
      if (req.body?.asset !== undefined && !['USDC','USDT'].includes(req.body.asset)) throw new PocketBillsStoreError('BILLS_INVALID_ASSET', 'Select USDC or USDT.', 400)
      const asset = billAsset(req.body?.asset)
      if (asset === 'USDT' && !usdtBillsAllowed(String(req.body?.payer_wallet || ''), process.env, dependencies.now())) throw new PocketBillsStoreError('BILLS_ASSET_DISABLED', 'USDT bill payments are not enabled yet.', 503)
      const category = normalizeCategory(req.body?.category)
      const country = billDestination(req.body?.country)
      if (isInternationalBillCountry(country) && !['airtime','data'].includes(category)) throw new PocketBillsStoreError('BILLS_COUNTRY_UNAVAILABLE','Only airtime and mobile data are currently available outside Nigeria.',400)
      if (!dependencies.config.liveCategories.includes(category)) {
        return respond.fail(new PocketBillsStoreError('BILLS_CATEGORY_DISABLED', `${categoryLabel(category)} is not enabled for this VTpass account.`, 503))
      }
      const serviceId = cleanText(req.body?.service_id, 40).toLowerCase()
      const phone = isInternationalBillCountry(country) ? normalizeInternationalBillPhone(country, String(req.body?.phone || '')) : category === 'data' ? normalizeDataRecipient(req.body?.phone, serviceId, dependencies.config.environment)
        : category === 'tv' || category === 'electricity' ? normalizeBillerCode(req.body?.phone, category)
          : normalizeNigerianPhone(req.body?.phone)
      const contactPhone = category === 'tv' || category === 'electricity' ? normalizeNigerianPhone(req.body?.contact_phone) : ''
      let amountNgn = canonicalNgn(req.body?.amount_ngn)
      const payerWallet = cleanText(req.body?.payer_wallet, 80)
      if (!phone) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_PHONE', category === 'tv' ? 'Enter a valid smartcard number.' : category === 'electricity' ? 'Enter a valid meter number.' : country === 'UG' ? 'Enter a valid Ugandan mobile number.' : country === 'KE' ? 'Enter a valid Kenyan mobile number.' : category === 'data' ? 'Enter a valid Nigerian phone number.' : 'Enter a valid Nigerian phone number.'), 'phone')
      if ((category === 'tv' || category === 'electricity') && !contactPhone) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_PHONE', 'Enter a valid Nigerian contact phone number.'), 'contactPhone')
      if (country === 'NG' && dependencies.config.environment === 'sandbox' && category === 'airtime' && phone !== '08011111111') {
        return respond.fail(new PocketBillsStoreError(
          'BILLS_SANDBOX_PHONE_REQUIRED',
          'VTpass sandbox Airtime uses the test number 08011111111. No real Airtime is delivered.',
        ), 'phone')
      }
      const linkedPayerWallet = await dependencies.readPayerWallet(identity.userId)
      if (!linkedPayerWallet || linkedPayerWallet.toLowerCase() !== payerWallet.toLowerCase()) {
        return respond.fail(new PocketBillsStoreError('BILLS_WALLET_NOT_LINKED', 'Open your linked Base Circle wallet first.', 409), 'payerWallet')
      }

      const services = await servicesForCategory(dependencies.provider, category, country)
      const service = services.find(item => item.serviceId === serviceId)
      if (!service) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_SERVICE', `Select a supported ${categoryLabel(category)} provider.`), 'serviceId')
      let variationCode = ''
      let variationName = ''
      let customerName = ''
      let customerAddress = ''
      let international: InternationalBill | undefined
      if (isInternationalBillCountry(country)) {
        if (!identity.email) throw new PocketBillsStoreError('BILLS_EMAIL_REQUIRED','Sign in with your verified email before purchasing.')
        const operatorId=internationalOperator(serviceId,country),productTypeId=category==='data'?'4':'1',deliveryCurrency=billLocalCurrency(country) as 'UGX'|'KES'
        const variations=await dependencies.provider.listInternationalVariations(country,operatorId,productTypeId)
        const variation=category==='airtime'?variations.find(v=>!v.fixedPrice):variations.find(v=>v.variationCode===req.body?.variation_code)
        if(!variation) throw new PocketBillsStoreError('BILLS_INVALID_VARIATION',`Select an available ${country === 'KE' ? 'Kenya' : 'Uganda'} product.`)
        const priced=priceInternationalBill(variation,req.body?.amount_local,deliveryCurrency)
        amountNgn=priced.amountNgn;variationCode=variation.variationCode;variationName=variation.name
        international={country,operatorId,productTypeId,deliveryCurrency,deliveryAmount:priced.deliveryAmount}
      } else if (category === 'data' || category === 'tv') {
        variationCode = cleanText(req.body?.variation_code, 100)
        const variations = await dependencies.provider.listServiceVariations(serviceId)
        const variation = variations.find(item => item.variationCode === variationCode)
        if (!variation) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_VARIATION', `Select an available ${category === 'tv' ? 'TV package' : 'Data plan'}.`), 'variationCode')
        amountNgn = canonicalNgn(String(variation.amount))
        variationName = variation.name
      }
      if (category === 'electricity') {
        variationCode = cleanText(req.body?.variation_code, 20).toLowerCase()
        if (variationCode !== 'prepaid' && variationCode !== 'postpaid') return respond.fail(new PocketBillsStoreError('BILLS_INVALID_VARIATION', 'Select prepaid or postpaid.'), 'variationCode')
        variationName = variationCode === 'prepaid' ? 'Prepaid meter' : 'Postpaid meter'
      }
      if (category === 'electricity' || (category === 'tv' && tvRequiresCustomerVerification(serviceId))) {
        const verified = await dependencies.provider.verifyCustomer({ category, serviceId, billersCode: phone, variationCode })
        customerName = verified.customerName
        customerAddress = verified.customerAddress
        if (category === 'tv' && !customerName) return respond.fail(new PocketBillsStoreError('BILLS_CUSTOMER_NOT_VERIFIED', 'VTpass did not confirm this smartcard.'), 'phone')
        const amount = Number(amountNgn)
        if (category === 'electricity' && verified.minimumAmount !== null && amount < verified.minimumAmount) return respond.fail(new PocketBillsStoreError('BILLS_AMOUNT_BELOW_PROVIDER_LIMIT', `Enter at least ${new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(verified.minimumAmount)} for this meter.`), 'amountNgn')
        if (category === 'electricity' && verified.maximumAmount !== null && amount > verified.maximumAmount) return respond.fail(new PocketBillsStoreError('BILLS_AMOUNT_ABOVE_PROVIDER_LIMIT', `Enter no more than ${new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', maximumFractionDigits: 2 }).format(verified.maximumAmount)} for this meter.`), 'amountNgn')
      } else if (category === 'tv') {
        customerName = 'ShowMax subscriber'
      }
      if (!amountNgn) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_AMOUNT', 'Enter a valid Naira amount.'), 'amountNgn')
      const amount = Number(amountNgn)
      if (service.minimumAmount !== null && amount < service.minimumAmount) return respond.fail(new PocketBillsStoreError('BILLS_AMOUNT_BELOW_PROVIDER_LIMIT', `Minimum ${service.name} amount is NGN ${service.minimumAmount}.`), 'amountNgn')
      if (service.maximumAmount !== null && amount > service.maximumAmount) return respond.fail(new PocketBillsStoreError('BILLS_AMOUNT_ABOVE_PROVIDER_LIMIT', `Maximum ${service.name} amount is NGN ${service.maximumAmount}.`), 'amountNgn')
      await assertProviderReserve(dependencies, amountNgn)

      const fx = await dependencies.readFxQuote('1', asset)
      if ((fx.asset ?? 'USDC') !== asset || fx.currency !== 'NGN' || fx.stale || fx.expiresAt <= dependencies.now()) throw new PocketBillsStoreError('BILLS_INVALID_QUOTE', 'A current quote for this payment asset is unavailable.', 503)
      if (asset === 'USDT' && !usdtBillsCanaryQuoteAllowed({wallet:linkedPayerWallet,phone,country,category,amountNgn,amount:usdcForNgn(amountNgn,fx.rate)},process.env,dependencies.now())) throw new PocketBillsStoreError('BILLS_CANARY_LIMIT', 'This payment is outside the approved USDT test.', 403)
      const created = await dependencies.store.createQuote({
        asset,
        ownerId: identity.userId,
        idempotencyKey,
        ...(international ? {international,providerEmail:identity.email} : {}),
        category,
        serviceId: service.serviceId,
        serviceName: service.name,
        variationCode,
        variationName,
        phone,
        contactPhone,
        customerName,
        customerAddress,
        amountNgn,
        amountUsdc: usdcForNgn(amountNgn, fx.rate),
        chargePlatformFee: true,
        fxRateNgnPerUsdc: String(fx.rate),
        payerWallet,
        // The FX rate is validated when it is read, then fixed for this intent.
        // Give the user enough time to review and authorize without racing a
        // short-lived provider cache timestamp.
        quoteExpiresAt: dependencies.now() + POCKET_BILLS_QUOTE_LIFETIME_MS,
      })
      const execution = await syncBillExecution(dependencies, created.intent)
      return respond.success({ intent: publicBillIntent(created.intent, execution), replayed: !created.created })
    } catch (error) {
      return respond.fail(error)
    }
  }
}

export async function confirmPocketBillPayment(dependencies: BillsDependencies, ownerId: string, intentId: string, txHash: string) {
  const current = await dependencies.store.getOwnedIntent(ownerId, intentId)
  let cashFeeUsdc:string|undefined
  if (current.serviceCash) {
    const {serviceEvidence}=await import('./gateway-service-payment.js')
    const evidence=await serviceEvidence({kind:'bill',item:current})
    if(!evidence){
      if(current.state==='awaiting_payment'){
        const {pendingServiceStatus}=await import('./gateway-service-payment.js')
        const pending=await pendingServiceStatus({kind:'bill',item:current})
        if(pending.unsent)return dependencies.store.retireUnsentCash(ownerId,intentId,current.serviceCash.revision)
        if(pending.fee!==undefined)return {...current,cashFeeUsdc:(await import('viem')).formatUnits(BigInt(pending.fee),6)}
      }
      return current
    }
    txHash=evidence.tx
    if(evidence.fee!=null)cashFeeUsdc=(await import('viem')).formatUnits(BigInt(evidence.fee),6)
  } else if (!current.txHash && (current.state !== 'awaiting_payment' || !current.submittedTxHash || current.submittedTxHash !== txHash)) {
    await dependencies.store.recordSubmittedPayment(ownerId, intentId, txHash)
  }
  let confirmedAt: string | undefined
  let paymentAmountUsdc: string | undefined
  if (!current.txHash && !current.serviceCash) {
    try {
      const verification = await dependencies.verifyTransfer({
        chain: 'base',
        token: billAsset(current.asset),
        confirmation: 'base-included',
        txHash,
        payer: current.payerWallet,
        recipient: current.treasuryAddress,
        minAmount: current.amountUsdc,
        notBefore: new Date(current.createdAt).toISOString(),
        notAfter: new Date(current.quoteExpiresAt + POCKET_BILLS_CONFIRMATION_GRACE_MS).toISOString(),
      })
      confirmedAt = verification.confirmedAt
      paymentAmountUsdc = verification.amount
    } catch (error) {
      const failure = paymentVerificationError(error)
      // Never infer non-payment from a timeout. Retain the original hash for recovery.
      const overdue = dependencies.now() - current.quoteExpiresAt >= 24 * 60 * 60_000
      if (overdue || failure.code === 'BILLS_PAYMENT_PENDING' || failure.code === 'BILLS_PAYMENT_VERIFIER_UNAVAILABLE') {
        const latest = await dependencies.store.getOwnedIntent(ownerId, intentId)
        const execution = await syncBillExecution(dependencies, latest)
        if (overdue && !latest.txHash && latest.state === 'awaiting_payment' && latest.submittedTxHash === txHash &&
            execution.state === 'submitted' && execution.transactionHash === txHash) {
          await dependencies.executions.update({ownerId,intentId:execution.id,expectedState:'submitted',state:'needs_review',failureCode:'BILL_RECEIPT_UNVERIFIED'})
        }
      }
      throw failure
    }
  }
  const paid = await dependencies.store.recordVerifiedPayment({ ownerId: ownerId, intentId, txHash, paymentAmountUsdc, confirmedAt, serviceRevision:current.serviceCash?.revision,cashFeeUsdc })
  if (paid.state !== 'payment_confirmed') return paid
  if (!dependencies.config.canVend) {
    const review = await dependencies.store.markNeedsReview(ownerId, intentId, 'Provider vending was disabled after on-chain payment confirmation.')
    return review
  }

  try {
    await assertProviderReserve(dependencies, paid.amountNgn)
  } catch (error) {
    const review = await dependencies.store.markNeedsReview(ownerId, intentId, error instanceof Error ? error.message : 'Provider reserve could not be verified.')
    return review
  }

  const claim = await dependencies.store.claimVending(ownerId, intentId)
  if (!claim.claimed) return claim.intent
  try {
    const result = claim.intent.international ? await dependencies.provider.purchaseInternational({international:claim.intent.international,variationCode:claim.intent.variationCode,phone:claim.intent.phone,requestId:claim.intent.requestId,email:claim.intent.providerEmail || ''}) : claim.intent.category === 'data' ? await dependencies.provider.purchaseData({
          serviceId: claim.intent.serviceId,
          variationCode: claim.intent.variationCode,
          phone: claim.intent.phone,
          amountNgn: claim.intent.amountNgn,
          requestId: claim.intent.requestId,
        })
      : claim.intent.category === 'tv' ? await dependencies.provider.purchaseTv({
          serviceId: claim.intent.serviceId, variationCode: claim.intent.variationCode, smartcard: claim.intent.phone,
          contactPhone: claim.intent.contactPhone, amountNgn: claim.intent.amountNgn, requestId: claim.intent.requestId,
        })
      : claim.intent.category === 'electricity' ? await dependencies.provider.purchaseElectricity({
          serviceId: claim.intent.serviceId, meterType: claim.intent.variationCode, meterNumber: claim.intent.phone,
          contactPhone: claim.intent.contactPhone, amountNgn: claim.intent.amountNgn, requestId: claim.intent.requestId,
        })
      : await dependencies.provider.purchaseAirtime({
          serviceId: claim.intent.serviceId,
          phone: claim.intent.phone,
          amountNgn: claim.intent.amountNgn,
          requestId: claim.intent.requestId,
        })
    const settled = await dependencies.store.recordProviderResult(ownerId, intentId, result)
    return settled
  } catch (error) {
    if (error instanceof VtpassClientError && error.outcomeUnknown) {
      const pending = await dependencies.store.recordProviderResult(ownerId, intentId, syntheticPending(claim.intent, error.message))
      return pending
    }
    if (error instanceof VtpassClientError && error.code === 'VTPASS_ACCESS_DENIED') {
      const failed = await dependencies.store.recordProviderResult(ownerId, intentId, syntheticFailed(claim.intent, error))
      return failed
    }
    const review = await dependencies.store.markNeedsReview(ownerId, intentId, error instanceof Error ? error.message : 'Provider purchase needs reconciliation.')
    return review
  }
}

export function createPocketBillsPayHandler(dependencies: BillsDependencies) {
  return async function pocketBillsPayHandler(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store')
    const requestId = dependencies.requestId()
    const respond = createResponder(req, res, requestId)
    if (req.method !== 'POST') return respond.fail(new PocketBillsStoreError('BILLS_METHOD_NOT_ALLOWED', 'Method not allowed.', 405))
    try {
      const identity = await dependencies.verifyUser(req)
      const sendIntent = async (intent: PocketBillsIntent, status: 'processing' | 'completed' = 'processing', extra: Record<string, unknown> = {}) => {
        const execution = await syncBillExecution(dependencies, intent)
        return respond.success({ intent: publicBillIntent(intent, execution), ...extra }, status)
      }
      const action = cleanText(req.body?.action, 30)
      const limit = action === 'status' || action === 'list'
        ? { windowMs: 60_000, max: 30 }
        : { windowMs: 60_000, max: 8 }
      await dependencies.store.consumeMutationLimit({ ownerId: identity.userId, action: `pay:${action || 'unknown'}`, ...limit })
      if (action === 'list') {
        const intents = await dependencies.store.listOwnedIntents(identity.userId, Number(req.body?.limit ?? 50))
        return respond.success({ intents: intents.map(publicPocketBillsIntent) })
      }
      if (action === 'limits') {
        return respond.success({ limits: await dependencies.store.readLimitUsage(identity.userId) })
      }

      const intentId = cleanText(req.body?.intent_id, 100)
      if (!intentId) return respond.fail(new PocketBillsStoreError('BILLS_MISSING_INTENT', 'Bill payment ID is required.'), 'intentId')

      if (action === 'cash-prepare' || action === 'cash-confirm') {
        if (!dependencies.config.canVend || !dependencies.config.refundsReady || dependencies.config.environment!=='live')
          return respond.fail(new PocketBillsStoreError('BILLS_DISABLED','Payment unavailable.',503))
        const owner=identity.userId
        const read=async()=>({kind:'bill' as const,item:await dependencies.store.getOwnedIntent(owner,intentId)})
        const {servicePayment}=await import('./gateway-service-payment.js')
        const {readCircleTreasuryConfig,createCircleDeveloperTreasuryClient}=await import('../circle-developer-treasury.js')
        const config=readCircleTreasuryConfig()
        if(config.treasuryAddress.toLowerCase()!==dependencies.config.treasuryAddress.toLowerCase())throw Error('Invalid treasury')
        const result=await servicePayment(owner,req.body,config.treasuryAddress,read,async cash=>{
          await Promise.all([createCircleDeveloperTreasuryClient({config}).verifyConfiguredWallet(),assertProviderReserve(dependencies,(await read()).item.amountNgn)])
          await dependencies.store.markAwaitingPayment(owner,intentId,cash)
        })
        return respond.success({review:result})
      }
      if (action === 'cash-review' && process.env.POCKET_SERVICE_CASH_REVIEW === 'true' && dependencies.config.canVend) {
        const current = await dependencies.store.getOwnedIntent(identity.userId, intentId)
        const {reviewServiceCash} = await import('./gateway-services.js')
        return respond.success({ review: await reviewServiceCash(identity.userId, {kind:'bill',item:current}, dependencies.config.treasuryAddress) })
      }
      if (action === 'prepare') {
        if (!dependencies.config.canVend) return respond.fail(new PocketBillsStoreError('BILLS_DISABLED', 'Bill payments are not enabled on this server.', 503))
        const current = await dependencies.store.getOwnedIntent(identity.userId, intentId)
        await assertProviderReserve(dependencies, current.amountNgn)
        const intent = await dependencies.store.markAwaitingPayment(identity.userId, intentId)
        return sendIntent(intent)
      }

      if (action === 'confirm') {
        const intent = await confirmPocketBillPayment(dependencies, identity.userId, intentId, cleanText(req.body?.tx_hash, 80).toLowerCase())
        return sendIntent(intent, intent.state === 'delivered' ? 'completed' : 'processing')
      }

      if (action === 'status') {
        let intent = await dependencies.store.getOwnedIntent(identity.userId, intentId)
        if(intent.serviceCash&&['awaiting_payment','payment_confirmed'].includes(intent.state))
          intent=await confirmPocketBillPayment(dependencies,identity.userId,intentId,'')
        let refreshed = false
        let refreshError = ''
        const refresh = req.body?.refresh !== false
        const canRequery = Boolean(intent.providerAttemptedAt) && ['vending', 'pending', 'delivered', 'provider_failed_unverified', 'refund_eligible', 'needs_review'].includes(intent.state)
        if (refresh && canRequery) {
          try {
            const result = await dependencies.provider.requeryTransaction(intent.requestId)
            intent = await dependencies.store.recordProviderResult(identity.userId, intentId, result, { requery: true })
            refreshed = true
          } catch (error) {
            refreshError = error instanceof Error ? error.message.slice(0, 180) : 'Provider status is temporarily unavailable.'
            intent = await dependencies.store.recordRequeryFailure(identity.userId, intentId, refreshError)
          }
        }
        return sendIntent(intent, intent.state === 'delivered' || intent.state === 'refunded' ? 'completed' : 'processing', { refreshed, ...(refreshError ? { refreshError } : {}) })
      }

      return respond.fail(new PocketBillsStoreError('BILLS_UNKNOWN_ACTION', 'Unknown bill-payment action.'))
    } catch (error) {
      return respond.fail(error)
    }
  }
}

export function createPocketBillsCatalogHandler(dependencies: BillsDependencies) {
  return async function pocketBillsCatalogHandler(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'private, no-store')
    const requestId = dependencies.requestId()
    const respond = createResponder(req, res, requestId)
    if (req.method !== 'GET') return respond.fail(new PocketBillsStoreError('BILLS_METHOD_NOT_ALLOWED', 'Method not allowed.', 405))
    if (!dependencies.config.canVend) return respond.fail(new PocketBillsStoreError('BILLS_DISABLED', 'Bill payments are not enabled on this server.', 503))
    try {
      const identity = await dependencies.verifyUser(req)
      const category = normalizeCategory(req.query?.category || 'data')
      const country = billDestination(req.query?.country)
      if (!dependencies.config.liveCategories.includes(category)) return respond.fail(new PocketBillsStoreError('BILLS_CATEGORY_DISABLED', `${categoryLabel(category)} is not enabled for this VTpass account.`, 503))
      await dependencies.store.consumeMutationLimit({ ownerId: identity.userId, action: `catalog:${category}`, windowMs: 60_000, max: 20 })
      const serviceId = cleanText(req.query?.service_id, 40).toLowerCase()
      const services = await servicesForCategory(dependencies.provider, category, country)
      if (req.query?.limits === 'true') {
        const [fx,usage]=await Promise.all([dependencies.readFxQuote('1','USDC'),dependencies.store.readLimitUsage(identity.userId)])
        if(fx.stale||fx.expiresAt<=dependencies.now()||fx.currency!=='NGN'||(fx.asset??'USDC')!=='USDC')throw new PocketBillsStoreError('BILLS_INVALID_QUOTE','Current limits are unavailable. Try again.',503)
        const remainingUsd=category==='airtime'?usage.airtime.remainingTodayUsd:usage.otherBills.remainingTodayUsd
        return respond.success({limits:await readBillCountryLimits({country,category,services,provider:dependencies.provider,ngnPerUsd:fx.rate,remainingUsd,now:dependencies.now()})})
      }
      if (!serviceId) {
        if (isInternationalBillCountry(country) && !services.length) return respond.fail(new PocketBillsStoreError('BILLS_COUNTRY_UNAVAILABLE',`VTpass has no ${category === 'data' ? 'mobile data' : 'airtime'} providers available for ${country === 'KE' ? 'Kenya' : 'Uganda'} on this account yet.`,503))
        return respond.success({ services: services.map(service => ({ serviceId: service.serviceId, name: service.name, minimumAmount:service.minimumAmount, maximumAmount:service.maximumAmount, ...(service.imageUrl?{imageUrl:service.imageUrl}:{}) })) })
      }
      const service = services.find(item => item.serviceId === serviceId)
      if (!service) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_SERVICE', `Select a supported ${categoryLabel(category)} provider.`), 'serviceId')
      if (isInternationalBillCountry(country)) {
        const currency=billLocalCurrency(country) as 'UGX'|'KES'
        const plans=await dependencies.provider.listInternationalVariations(country,internationalOperator(serviceId,country),category==='data'?'4':'1')
        if (!plans.length) return respond.fail(new PocketBillsStoreError('BILLS_PLANS_UNAVAILABLE',`No ${category === 'airtime' ? 'airtime amounts' : 'data plans'} are currently available for ${country === 'KE' ? 'Kenya' : 'Uganda'}.`,503))
        return respond.success({variations:plans.map(v=>({variationCode:v.variationCode,name:v.name,fixedPrice:v.fixedPrice,amountNgn:v.fixedPrice?v.chargedAmount.toFixed(2):'0',amountLocal:v.fixedPrice?v.amount.toFixed(2):'0',currency,minimum:v.minimum,maximum:v.maximum,available:true}))})
      }
      if (category === 'airtime') return respond.success({variations:[]})
      if (category === 'electricity') return respond.success({ service: { serviceId: service.serviceId, name: service.name }, variations: [] })
      const popular = category === 'data' ? await dependencies.store.popularDataPlans(serviceId).catch(() => []) : []
      const popularityRanks = new Map(popular.map((code, index) => [code, index + 1]))
      const variations = (await dependencies.provider.listServiceVariations(serviceId))
        .map(item => ({
          variationCode: item.variationCode,
          name: item.name,
          amountNgn: canonicalNgn(String(item.amount)),
          available: Number.isFinite(item.amount) && item.amount > 0,
          ...(popularityRanks.has(item.variationCode) ? { popularityRank: popularityRanks.get(item.variationCode) } : {}),
        }))
      if (!variations.length) throw new PocketBillsStoreError('BILLS_PLANS_UNAVAILABLE', `No ${category === 'tv' ? 'TV packages' : 'Data plans'} are currently available from this provider.`, 503)
      return respond.success({ service: { serviceId: service.serviceId, name: service.name }, variations })
    } catch (error) {
      return respond.fail(error)
    }
  }
}

export function createPocketBillsVerifyHandler(dependencies: BillsDependencies) {
  return async function pocketBillsVerifyHandler(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'private, no-store')
    const respond = createResponder(req, res, dependencies.requestId())
    if (req.method !== 'POST') return respond.fail(new PocketBillsStoreError('BILLS_METHOD_NOT_ALLOWED', 'Method not allowed.', 405))
    if (!dependencies.config.canVend) return respond.fail(new PocketBillsStoreError('BILLS_VERIFY_DISABLED', 'Customer verification is not enabled.', 503))
    try {
      if (billDestination(req.body?.country) !== 'NG') throw new PocketBillsStoreError('BILLS_COUNTRY_UNAVAILABLE','This service is available for Nigerian accounts only.')
      const identity = await dependencies.verifyUser(req)
      await dependencies.store.consumeMutationLimit({ ownerId: identity.userId, action: 'verify', windowMs: 60_000, max: 12 })
      const category = normalizeCategory(req.body?.category)
      if (category !== 'tv' && category !== 'electricity') return respond.fail(new PocketBillsStoreError('BILLS_INVALID_CATEGORY', 'Select TV or Electricity.'))
      if (!dependencies.config.liveCategories.includes(category)) return respond.fail(new PocketBillsStoreError('BILLS_CATEGORY_DISABLED', `${categoryLabel(category)} is not enabled for this VTpass account.`, 503))
      const serviceId = cleanText(req.body?.service_id, 40).toLowerCase()
      const services = await servicesForCategory(dependencies.provider, category)
      if (!services.some(service => service.serviceId === serviceId)) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_SERVICE', `Select a supported ${categoryLabel(category)} provider.`), 'serviceId')
      const billersCode = normalizeBillerCode(req.body?.billers_code, category)
      if (!billersCode) return respond.fail(new PocketBillsStoreError('BILLS_INVALID_ACCOUNT', `Enter a valid ${category === 'tv' ? 'smartcard' : 'meter'} number.`), 'billersCode')
      const variationCode = category === 'electricity' ? cleanText(req.body?.variation_code, 20).toLowerCase() : ''
      if (category === 'tv' && !tvRequiresCustomerVerification(serviceId)) {
        return respond.fail(new PocketBillsStoreError('BILLS_VERIFY_NOT_REQUIRED', 'This provider uses the subscriber phone number and does not require account verification.', 409))
      }
      const verification = await dependencies.provider.verifyCustomer({ category, serviceId, billersCode, variationCode })
      const service = services.find(item => item.serviceId === serviceId)!
      const minimums = [verification.minimumAmount, service.minimumAmount].filter((value): value is number => value !== null && value > 0)
      const maximums = [verification.maximumAmount, service.maximumAmount].filter((value): value is number => value !== null && value > 0)
      return respond.success({ verification: { ...verification, minimumAmount: minimums.length ? Math.max(...minimums) : null, maximumAmount: maximums.length ? Math.min(...maximums) : null, serviceId, billersCode, variationCode } })
    } catch (error) {
      return respond.fail(error)
    }
  }
}

let defaultHandlers: {
  catalog: ReturnType<typeof createPocketBillsCatalogHandler>
  quote: ReturnType<typeof createPocketBillsQuoteHandler>
  pay: ReturnType<typeof createPocketBillsPayHandler>
  verify: ReturnType<typeof createPocketBillsVerifyHandler>
  dependencies: BillsDependencies
} | null = null

function getDefaultHandlers() {
  if (defaultHandlers) return defaultHandlers
  // Initialize request adapters lazily so tests and runtime startup always use
  // the environment established by the server bootstrap.
  const config = readVtpassPhase0Config()
  const fxReaders = {USDC:createPocketFxQuoteReader(),USDT:createPocketFxQuoteReader({asset:'USDT'})}
  const dependencies: BillsDependencies = {
    config,
    verifyUser: verifiedPrivyUser,
    readPayerWallet: async ownerId => (await readCircleLink(circleLinkKey(ownerId, 'base', 'payment')))?.circleWalletAddress ?? '',
    store: createPocketBillsStore({ config }),
    provider: createVtpassClient({ config }),
    readFxQuote: (amount, asset = 'USDC') => fxReaders[asset](amount),
    verifyTransfer: verifyEvmUsdcTransfer,
    now: Date.now,
    requestId: randomUUID,
    executions: paymentExecutionRepository,
  }
  defaultHandlers = {
    catalog: createPocketBillsCatalogHandler(dependencies),
    quote: createPocketBillsQuoteHandler(dependencies),
    pay: createPocketBillsPayHandler(dependencies),
    verify: createPocketBillsVerifyHandler(dependencies),
    dependencies,
  }
  return defaultHandlers
}

export async function readPocketBillsLimitUsage(ownerId: string) {
  return getDefaultHandlers().dependencies.store.readLimitUsage(ownerId)
}

export async function reconcilePocketBillExecutionByResource(intentId: string) {
  const dependencies = getDefaultHandlers().dependencies
  let intent = await dependencies.store.getIntentById(intentId)
  if (intent.serviceCash&&['awaiting_payment','payment_confirmed'].includes(intent.state)) {
    intent=await confirmPocketBillPayment(dependencies,intent.ownerId,intent.id,'')
  } else if (!intent.txHash && intent.submittedTxHash) {
    intent = await confirmPocketBillPayment(dependencies, intent.ownerId, intent.id, intent.submittedTxHash)
  }
  if (intent.refundCircleTransactionId && ['refunding', 'refund_submitted'].includes(intent.state)) {
    const { reconcileSubmittedPocketBillRefund } = await import('./bills-refunds.js')
    intent = await reconcileSubmittedPocketBillRefund(intent.id)
  }
  // A concurrent handoff may have just called VTpass. Let it finish before requerying.
  const canRequery = Boolean(intent.providerAttemptedAt)
    && (!intent.serviceCash || (intent.state !== 'delivered' && Date.now()-Number(intent.providerAttemptedAt)>=15000))
    && ['vending', 'pending', 'delivered', 'provider_failed_unverified', 'refund_eligible', 'needs_review'].includes(intent.state)
  if (canRequery) {
    try {
      const result = await dependencies.provider.requeryTransaction(intent.requestId)
      intent = await dependencies.store.recordProviderResult(intent.ownerId, intent.id, result, { requery: true })
    } catch (error) {
      await dependencies.store.recordRequeryFailure(intent.ownerId, intent.id, error instanceof Error ? error.message : 'Provider status is temporarily unavailable.')
      throw error
    }
  }
  return { intent, execution: await syncBillExecution(dependencies, intent), requeried: canRequery }
}

export async function pocketBillsCatalogHandler(req: Request, res: Response) {
  return getDefaultHandlers().catalog(req, res)
}

export async function pocketBillsQuoteHandler(req: Request, res: Response) {
  return getDefaultHandlers().quote(req, res)
}

export async function pocketBillsPayHandler(req: Request, res: Response) {
  return getDefaultHandlers().pay(req, res)
}

export async function pocketBillsVerifyHandler(req: Request, res: Response) {
  return getDefaultHandlers().verify(req, res)
}
