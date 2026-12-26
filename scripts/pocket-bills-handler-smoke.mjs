import assert from 'node:assert/strict'
import { createPocketBillsCatalogHandler, createPocketBillsQuoteHandler, createPocketBillsPayHandler, createPocketBillsVerifyHandler, confirmPocketBillPayment, syncBillExecution } from '../api/pocket/bills.ts'
import { createPocketBillsStore } from '../api/pocket/bills-store.ts'
import { VtpassClientError } from '../api/vtpass-client.ts'
import { readVtpassPhase0Config } from '../api/vtpass-config.ts'
import { createPaymentExecutionRepository } from '../api/pocket/payment-execution-intents.ts'

const env = {
  VTPASS_ENVIRONMENT: 'sandbox',
  VTPASS_API_BASE: 'https://sandbox.vtpass.com',
  VTPASS_API_KEY: 'static-api-key',
  VTPASS_PUBLIC_KEY: 'PK_public',
  VTPASS_SECRET_KEY: 'SK_secret',
  POCKET_BILLS_ENABLED: 'false',
  VTPASS_SANDBOX_VENDING_ENABLED: 'true',
  VTPASS_LIVE_VENDING_ENABLED: 'false',
  VTPASS_AIRTIME_WHITELIST_CONFIRMED: 'true',
  VTPASS_DATA_WHITELIST_CONFIRMED: 'true',
  VTPASS_TV_WHITELIST_CONFIRMED: 'true',
  VTPASS_ELECTRICITY_WHITELIST_CONFIRMED: 'true',
  POCKET_BILLS_REFUNDS_READY: 'false',
  POCKET_BILLS_TREASURY_ADDRESS: '0x1111111111111111111111111111111111111111',
  POCKET_BILLS_MIN_NGN: '100',
  POCKET_BILLS_MAX_NGN: '1000',
  POCKET_BILLS_DAILY_LIMIT_NGN: '10000',
  VTPASS_MINIMUM_WALLET_BALANCE_NGN: '5000',
  POCKET_BILLS_STORE_KEY: 'hashpaylink:pocket-bills:handler-test',
}

function memoryStorage() {
  let value
  let queue = Promise.resolve()
  return {
    ready: () => true,
    async read() { return value === undefined ? undefined : structuredClone(value) },
    async mutate(_key, fn) {
      let release
      const previous = queue
      queue = new Promise(resolve => { release = resolve })
      await previous
      try {
        value = structuredClone(await fn(value === undefined ? undefined : structuredClone(value)))
        return structuredClone(value)
      } finally { release() }
    },
  }
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; return this },
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

async function request(handler, body, options = {}) {
  const response = responseRecorder()
  await handler({
    method: options.method ?? 'POST',
    body,
    headers: {
      authorization: 'Bearer pocket-test',
      'idempotency-key': options.idempotencyKey ?? 'bill:handler:read:0001',
      'x-test-owner': options.owner ?? 'did:privy:owner-1',
    },
    query: options.query ?? {},
  }, response)
  return response
}

let now = Date.parse('2026-07-19T12:00:00.000Z')
let uuidCounter = 0
let purchaseCalls = 0
let dataPurchaseCalls = 0
let tvPurchaseCalls = 0
let electricityPurchaseCalls = 0
let verificationCalls = 0
let lastVerificationInput
let providerMode = 'delivered'
let requeryMode = 'delivered'
let providerBalance = 2_000_000
const config = readVtpassPhase0Config(env)
assert.equal(config.canSandboxVend, true)
const store = createPocketBillsStore({
  config,
  storage: memoryStorage(),
  now: () => now,
  uuid: () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, '0')}`,
})

function providerResult(input, status = 'delivered') {
  return {
    status,
    providerCode: status === 'delivered' ? '000' : status === 'pending' ? '099' : '016',
    providerStatus: status,
    responseDescription: status === 'delivered' ? 'TRANSACTION SUCCESSFUL' : status.toUpperCase(),
    requestId: input.requestId,
    transactionId: status === 'pending' ? '' : `provider-${input.requestId}`,
    productName: 'MTN Airtime',
    recipient: input.phone,
    amountNgn: Number(input.amountNgn),
    purchasedCode: '',
    retryable: status === 'pending',
    requeryRequired: status === 'pending',
  }
}

const provider = {
  async getWalletBalance() { return providerBalance },
  async listAirtimeServices() {
    return [{ serviceId: 'mtn', name: 'MTN Airtime', minimumAmount: 50, maximumAmount: 5000, convenienceFee: '0', productType: 'fix', imageUrl: '' }]
  },
  async listDataServices() {
    return [
      { serviceId: 'mtn-data', name: 'MTN Data', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'airtel-data', name: 'Airtel Data', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'glo-data', name: 'GLO Data', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'etisalat-data', name: '9mobile Data', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'smile-direct-data', name: 'Smile', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'spectranet', name: 'Spectranet', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'glo-sme-data', name: 'GLO Data SME', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
    ]
  },
  async listTvServices() {
    return [
      { serviceId: 'dstv', name: 'DStv', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
      { serviceId: 'showmax', name: 'ShowMax', minimumAmount: 1, maximumAmount: 1000000, convenienceFee: '0', productType: 'fix', imageUrl: '' },
    ]
  },
  async listElectricityServices() {
    return [{ serviceId: 'ikeja-electric', name: 'Ikeja Electric', minimumAmount: 100, maximumAmount: 1000, convenienceFee: '0', productType: 'flexible', imageUrl: '' }]
  },
  async listServiceVariations(serviceId) {
    if (serviceId === 'dstv') return [{ variationCode: 'dstv-yanga', name: 'DStv Yanga', amount: 1500, fixedPrice: true }]
    if (serviceId === 'showmax') return [{ variationCode: 'sports-only-1', name: 'Sports Only - N3,200', amount: 3200, fixedPrice: true }]
    assert.equal(serviceId, 'mtn-data')
    return [
      { variationCode: 'mtn-100mb-100', name: 'N100 100MB - 24 hrs', amount: 100, fixedPrice: true },
      { variationCode: 'mtn-2gb-1500', name: 'N1500 2GB - 30 days', amount: 1500, fixedPrice: true },
    ]
  },
  async verifyCustomer(input) {
    assert.ok(input.category === 'tv' || input.category === 'electricity')
    return { valid: true, customerName: 'TEST CUSTOMER', customerAddress: '1 Test Street', currentBouquet: '', renewalAmount: null, minimumAmount: input.category === 'electricity' ? 100 : null, maximumAmount: input.category === 'electricity' ? 1000 : null }
  },
  async purchaseAirtime(input) {
    purchaseCalls += 1
    if (providerMode === 'unknown') {
      throw new VtpassClientError({ code: 'VTPASS_OUTCOME_UNKNOWN', message: 'Provider response was not received.', status: 503, retryable: true, outcomeUnknown: true })
    }
    if (providerMode === 'denied') {
      throw new VtpassClientError({ code: 'VTPASS_ACCESS_DENIED', message: 'Provider denied the request.', status: 403 })
    }
    return providerResult(input, providerMode)
  },
  async purchaseData(input) {
    dataPurchaseCalls += 1
    assert.equal(input.serviceId, 'mtn-data')
    assert.equal(input.variationCode, 'mtn-100mb-100')
    return { ...providerResult(input, providerMode), productName: 'MTN Data', amountNgn: Number(input.amountNgn) + 1 }
  },
  async purchaseTv(input) {
    tvPurchaseCalls += 1
    assert.equal(input.smartcard, '1212121212')
    return { ...providerResult({ ...input, phone: input.smartcard }, providerMode), productName: 'DStv Yanga' }
  },
  async purchaseElectricity(input) {
    electricityPurchaseCalls += 1
    assert.equal(input.meterNumber, '1111111111111')
    return { ...providerResult({ ...input, phone: input.meterNumber }, providerMode), productName: 'Ikeja Electric', purchasedCode: providerMode === 'delivered' ? 'Token : 26362054405982757802' : '' }
  },
  async requeryTransaction(requestId) {
    if (requeryMode === 'error') throw new VtpassClientError({ code: 'VTPASS_UNAVAILABLE', message: 'Provider status unavailable.', status: 503, retryable: true })
    const intent = (await store.listOwnedIntents('did:privy:owner-1', 100)).find(item => item.requestId === requestId)
    assert.ok(intent)
    return providerResult({ requestId, phone: intent.phone, amountNgn: intent.amountNgn }, requeryMode)
  },
}

let verifyMode = 'success'
const executionStorage = memoryStorage()
let executionCounter = 0
const executions = createPaymentExecutionRepository({
  durable: true,
  mutateDurable: executionStorage.mutate,
  readDurable: executionStorage.read,
  now: () => now,
  createId: () => `pex_bill_${++executionCounter}`,
})
const dependencies = {
  config,
  store,
  provider,
  verifyUser: async req => ({ userId: req.headers['x-test-owner'], email: 'owner@example.com', wallets: [] }),
  readPayerWallet: async ownerId => ownerId === 'did:privy:owner-1' ? '0x2222222222222222222222222222222222222222' : '',
  readFxQuote: async (_amount, asset = 'USDC') => ({ asset, currency: 'NGN', rate: 1400, fetchedAt: now, expiresAt: now + 60_000, source: 'paycrest' }),
  verifyTransfer: async input => {
    verificationCalls += 1
    lastVerificationInput = input
    assert.equal(input.chain, 'base')
    assert.equal(input.confirmation, 'base-included')
    assert.equal(input.recipient, config.treasuryAddress)
    assert.equal(input.payer, '0x2222222222222222222222222222222222222222')
    assert.ok(/^\d+(?:\.\d{1,6})?$/.test(input.minAmount))
    if (verifyMode === 'finalizing') throw new Error('Transaction is not finalized yet.')
    if (verifyMode === 'pending') throw new Error('Transaction receipt was not found yet.')
    if (verifyMode === 'invalid') throw new Error('No matching USDC transfer to recipient for at least 0.071429 USDC.')
    return { ok: true, amountUnits: String(BigInt(Math.round(Number(input.minAmount) * 1_000_000))), amount: input.minAmount, confirmedAt: new Date(now + 10_000).toISOString() }
  },
  now: () => now,
  requestId: () => `http-request-${++uuidCounter}`,
  executions,
}
const quoteHandler = createPocketBillsQuoteHandler(dependencies)
const payHandler = createPocketBillsPayHandler(dependencies)
const catalogHandler = createPocketBillsCatalogHandler(dependencies)
const verifyHandler = createPocketBillsVerifyHandler(dependencies)
const tvDisabledConfig = readVtpassPhase0Config({ ...env, VTPASS_TV_WHITELIST_CONFIRMED: 'false' })
const tvDisabledCatalogHandler = createPocketBillsCatalogHandler({ ...dependencies, config: tvDisabledConfig })
const tvDisabledQuoteHandler = createPocketBillsQuoteHandler({ ...dependencies, config: tvDisabledConfig })

async function createQuote(idempotencyKey, phone = '08011111111') {
  return request(quoteHandler, {
    service_id: 'mtn', phone, amount_ngn: '100', payer_wallet: '0x2222222222222222222222222222222222222222',
  }, { idempotencyKey })
}

async function createDataQuote(idempotencyKey, variationCode = 'mtn-100mb-100') {
  return request(quoteHandler, {
    category: 'data', service_id: 'mtn-data', variation_code: variationCode, phone: '08011111111', amount_ngn: '1', payer_wallet: '0x2222222222222222222222222222222222222222',
  }, { idempotencyKey })
}

async function createTvQuote(idempotencyKey) {
  return request(quoteHandler, { category: 'tv', service_id: 'dstv', variation_code: 'dstv-yanga', phone: '1212121212', contact_phone: '08011111111', payer_wallet: '0x2222222222222222222222222222222222222222' }, { idempotencyKey })
}

async function createShowmaxQuote(idempotencyKey) {
  return request(quoteHandler, { category: 'tv', service_id: 'showmax', variation_code: 'sports-only-1', phone: '08011111111', contact_phone: '08011111111', payer_wallet: '0x2222222222222222222222222222222222222222' }, { idempotencyKey })
}

async function createElectricityQuote(idempotencyKey) {
  return request(quoteHandler, { category: 'electricity', service_id: 'ikeja-electric', variation_code: 'prepaid', phone: '1111111111111', contact_phone: '08011111111', amount_ngn: '100', payer_wallet: '0x2222222222222222222222222222222222222222' }, { idempotencyKey })
}

const disabledTvCatalog = await request(tvDisabledCatalogHandler, {}, { method: 'GET', query: { category: 'tv' } })
assert.equal(disabledTvCatalog.statusCode, 503)
assert.equal(disabledTvCatalog.body.error.code, 'PROVIDER_UNAVAILABLE')
assert.equal(disabledTvCatalog.body.error.reason, 'BILLS_CATEGORY_DISABLED')
const disabledTvQuote = await request(tvDisabledQuoteHandler, { category: 'tv', service_id: 'dstv', variation_code: 'dstv-yanga', phone: '1212121212', contact_phone: '08011111111', payer_wallet: '0x2222222222222222222222222222222222222222' }, { idempotencyKey: 'bill:handler:tv:disabled' })
assert.equal(disabledTvQuote.statusCode, 503)
assert.equal(disabledTvQuote.body.error.code, 'PROVIDER_UNAVAILABLE')
assert.equal(disabledTvQuote.body.error.reason, 'BILLS_CATEGORY_DISABLED')

const dataServices = await request(catalogHandler, {}, { method: 'GET' })
assert.deepEqual(dataServices.body.data.services, [
  { serviceId: 'mtn-data', name: 'MTN Data' },
  { serviceId: 'airtel-data', name: 'Airtel Data' },
  { serviceId: 'glo-data', name: 'GLO Data' },
  { serviceId: 'etisalat-data', name: '9mobile Data' },
].map(service=>({...service,minimumAmount:1,maximumAmount:1000000})))
const dataPlans = await request(catalogHandler, {}, { method: 'GET', query: { service_id: 'mtn-data' } })
assert.deepEqual(dataPlans.body.data.variations, [
  { variationCode: 'mtn-100mb-100', name: 'N100 100MB - 24 hrs', amountNgn: '100.00', available: true },
  { variationCode: 'mtn-2gb-1500', name: 'N1500 2GB - 30 days', amountNgn: '1500.00', available: true },
])

const tvServices = await request(catalogHandler, {}, { method: 'GET', query: { category: 'tv' } })
assert.deepEqual(tvServices.body.data.services, [{ serviceId: 'dstv', name: 'DStv' }, { serviceId: 'showmax', name: 'ShowMax' }].map(service=>({...service,minimumAmount:1,maximumAmount:1000000})))
const tvPlans = await request(catalogHandler, {}, { method: 'GET', query: { category: 'tv', service_id: 'dstv' } })
assert.equal(tvPlans.body.data.variations[0].variationCode, 'dstv-yanga')
const electricityServices = await request(catalogHandler, {}, { method: 'GET', query: { category: 'electricity' } })
assert.deepEqual(electricityServices.body.data.services, [{ serviceId: 'ikeja-electric', name: 'Ikeja Electric',minimumAmount:100,maximumAmount:1000 }])
const verifiedTv = await request(verifyHandler, { category: 'tv', service_id: 'dstv', billers_code: '1212121212' })
assert.equal(verifiedTv.body.data.verification.customerName, 'TEST CUSTOMER')
const showmaxVerify = await request(verifyHandler, { category: 'tv', service_id: 'showmax', billers_code: '08011111111' })
assert.equal(showmaxVerify.statusCode, 409)
assert.equal(showmaxVerify.body.error.reason, 'BILLS_VERIFY_NOT_REQUIRED')
const verifiedMeter = await request(verifyHandler, { category: 'electricity', service_id: 'ikeja-electric', billers_code: '1111111111111', variation_code: 'prepaid' })
assert.equal(verifiedMeter.body.data.verification.customerName, 'TEST CUSTOMER')

const airtimeBelowProviderMinimum = await request(quoteHandler, {
  service_id: 'mtn', phone: '08011111111', amount_ngn: '49', payer_wallet: '0x2222222222222222222222222222222222222222',
}, { idempotencyKey: 'bill:provider:min:airtime' })
assert.equal(airtimeBelowProviderMinimum.statusCode, 400)
assert.equal(airtimeBelowProviderMinimum.body.error.reason, 'BILLS_AMOUNT_BELOW_PROVIDER_LIMIT')
assert.match(airtimeBelowProviderMinimum.body.error.message, /NGN 50/)

const airtimeAboveProviderMaximum = await request(quoteHandler, {
  service_id: 'mtn', phone: '08011111111', amount_ngn: '5001', payer_wallet: '0x2222222222222222222222222222222222222222',
}, { idempotencyKey: 'bill:provider:max:airtime' })
assert.equal(airtimeAboveProviderMaximum.statusCode, 400)
assert.equal(airtimeAboveProviderMaximum.body.error.reason, 'BILLS_AMOUNT_ABOVE_PROVIDER_LIMIT')
assert.match(airtimeAboveProviderMaximum.body.error.message, /NGN 5000/)

const meterBelowProviderMinimum = await request(quoteHandler, {
  category: 'electricity', service_id: 'ikeja-electric', variation_code: 'prepaid', phone: '1111111111111', contact_phone: '08011111111', amount_ngn: '99', payer_wallet: '0x2222222222222222222222222222222222222222',
}, { idempotencyKey: 'bill:provider:min:meter' })
assert.equal(meterBelowProviderMinimum.statusCode, 400)
assert.equal(meterBelowProviderMinimum.body.error.reason, 'BILLS_AMOUNT_BELOW_PROVIDER_LIMIT')

const meterAboveProviderMaximum = await request(quoteHandler, {
  category: 'electricity', service_id: 'ikeja-electric', variation_code: 'prepaid', phone: '1111111111111', contact_phone: '08011111111', amount_ngn: '1001', payer_wallet: '0x2222222222222222222222222222222222222222',
}, { idempotencyKey: 'bill:provider:max:meter' })
assert.equal(meterAboveProviderMaximum.statusCode, 400)
assert.equal(meterAboveProviderMaximum.body.error.reason, 'BILLS_AMOUNT_ABOVE_PROVIDER_LIMIT')

const badDataPlan = await createDataQuote('bill:handler:data:bad-plan', 'invented-plan')
assert.equal(badDataPlan.statusCode, 400)
assert.equal(badDataPlan.body.error.field, 'variationCode')

const dataQuote = await createDataQuote('bill:handler:data:quote:0001')
assert.equal(dataQuote.statusCode, 200)
assert.equal(dataQuote.body.data.intent.category, 'data')
assert.equal(dataQuote.body.data.intent.amountNgn, '100')
assert.equal(dataQuote.body.data.intent.variationCode, 'mtn-100mb-100')
const largerDataQuote = await createDataQuote('bill:handler:data:quote:larger', 'mtn-2gb-1500')
assert.equal(largerDataQuote.statusCode, 200)
assert.equal(largerDataQuote.body.data.intent.amountNgn, '1500')
await request(payHandler, { action: 'prepare', intent_id: dataQuote.body.data.intent.id })
const dataConfirmed = await request(payHandler, { action: 'confirm', intent_id: dataQuote.body.data.intent.id, tx_hash: `0x${'9'.repeat(64)}` })
assert.equal(dataConfirmed.body.data.intent.state, 'delivered')
assert.equal(dataPurchaseCalls, 1)

const tvQuote = await createTvQuote('bill:handler:tv:quote:0001')
assert.equal(tvQuote.statusCode, 200)
assert.equal(tvQuote.body.data.intent.category, 'tv')
assert.equal(tvQuote.body.data.intent.customerName, 'TEST CUSTOMER')
await request(payHandler, { action: 'prepare', intent_id: tvQuote.body.data.intent.id })
const tvConfirmed = await request(payHandler, { action: 'confirm', intent_id: tvQuote.body.data.intent.id, tx_hash: `0x${'8'.repeat(64)}` })
assert.equal(tvConfirmed.body.data.intent.state, 'delivered')
assert.equal(tvPurchaseCalls, 1)
const showmaxQuote = await createShowmaxQuote('bill:handler:showmax:quote:0001')
assert.equal(showmaxQuote.statusCode, 200)
assert.equal(showmaxQuote.body.data.intent.phone, '08011111111')
assert.equal(showmaxQuote.body.data.intent.customerName, 'ShowMax subscriber')
const electricityQuote = await createElectricityQuote('bill:handler:electricity:quote:0001')
assert.equal(electricityQuote.statusCode, 200)
assert.equal(electricityQuote.body.data.intent.category, 'electricity')
await request(payHandler, { action: 'prepare', intent_id: electricityQuote.body.data.intent.id })
const electricityConfirmed = await request(payHandler, { action: 'confirm', intent_id: electricityQuote.body.data.intent.id, tx_hash: `0x${'7'.repeat(64)}` })
assert.equal(electricityConfirmed.body.data.intent.state, 'delivered')
assert.equal(electricityConfirmed.body.data.intent.purchasedCode, 'Token : 26362054405982757802')
assert.equal(electricityPurchaseCalls, 1)
now += 61_000

const quoted = await createQuote('bill:handler:quote:0001')
assert.equal(quoted.statusCode, 200)
assert.equal(quoted.body.data.intent.state, 'quoted')
assert.equal(quoted.body.data.intent.quoteExpiresAt - now, 5 * 60_000)

const realSandboxPhone = await createQuote('bill:handler:quote:real-phone', '08106849696')
assert.equal(realSandboxPhone.statusCode, 400)
assert.equal(realSandboxPhone.body.error.message, 'VTpass sandbox Airtime uses the test number 08011111111. No real Airtime is delivered.')
assert.equal(quoted.body.data.intent.billAmountUsdc, '0.071429')
assert.equal(quoted.body.data.intent.platformFeeUsdc, '0.000178')
assert.equal(quoted.body.data.intent.amountUsdc, '0.071607')
assert.equal(quoted.body.data.replayed, false)
assert.equal(quoted.headers['cache-control'], 'no-store')
assert.equal(JSON.stringify(quoted.body).includes('ownerId'), false)

const quoteReplay = await createQuote('bill:handler:quote:0001')
assert.equal(quoteReplay.body.data.replayed, true)
assert.equal(quoteReplay.body.data.intent.id, quoted.body.data.intent.id)
assert.equal(quoteReplay.body.data.intent.amountUsdc, '0.071607', 'Replays must not add the fee twice')

const prepared = await request(payHandler, { action: 'prepare', intent_id: quoted.body.data.intent.id })
assert.equal(prepared.body.data.intent.state, 'awaiting_payment')
assert.match(prepared.body.data.intent.executionId, /^pex_bill_/)
assert.equal(prepared.body.data.intent.executionState, 'authorized')
const txHash = `0x${'a'.repeat(64)}`
const confirmed = await request(payHandler, { action: 'confirm', intent_id: quoted.body.data.intent.id, tx_hash: txHash })
assert.equal(confirmed.statusCode, 200)
assert.equal(lastVerificationInput.minAmount, '0.071607', 'On-chain payment must include the platform fee')
assert.equal(Date.parse(lastVerificationInput.notAfter), quoted.body.data.intent.quoteExpiresAt + 5 * 60_000)
assert.equal(confirmed.body.status, 'completed')
assert.equal(confirmed.body.data.intent.state, 'delivered')
assert.equal(confirmed.body.data.intent.executionId, prepared.body.data.intent.executionId)
assert.equal(confirmed.body.data.intent.executionState, 'completed')
assert.equal(purchaseCalls, 1)

const confirmedReplay = await request(payHandler, { action: 'confirm', intent_id: quoted.body.data.intent.id, tx_hash: txHash })
assert.equal(confirmedReplay.body.data.intent.state, 'delivered')
assert.equal(purchaseCalls, 1)
assert.equal(verificationCalls, 4)

// Two confirmations may verify independently, but only one may cross the
// atomic vending claim and call VTpass.
const concurrentQuote = await createQuote('bill:handler:quote:0002')
const concurrentId = concurrentQuote.body.data.intent.id
await request(payHandler, { action: 'prepare', intent_id: concurrentId })
const concurrentTx = `0x${'b'.repeat(64)}`
const beforeConcurrentCalls = purchaseCalls
const [concurrentA, concurrentB] = await Promise.all([
  request(payHandler, { action: 'confirm', intent_id: concurrentId, tx_hash: concurrentTx }),
  request(payHandler, { action: 'confirm', intent_id: concurrentId, tx_hash: concurrentTx }),
])
assert.equal(purchaseCalls, beforeConcurrentCalls + 1)
assert.ok(['vending', 'delivered'].includes(concurrentA.body.data.intent.state))
assert.ok(concurrentB.body.data?.intent, JSON.stringify(concurrentB.body))
assert.ok(['vending', 'delivered'].includes(concurrentB.body.data.intent.state))

// An ambiguous provider submission must remain pending and become delivered
// only after a provider requery returns a final result.
providerMode = 'unknown'
const pendingQuote = await createQuote('bill:handler:quote:0003')
const pendingId = pendingQuote.body.data.intent.id
await request(payHandler, { action: 'prepare', intent_id: pendingId })
const pendingConfirm = await request(payHandler, { action: 'confirm', intent_id: pendingId, tx_hash: `0x${'c'.repeat(64)}` })
assert.equal(pendingConfirm.body.data.intent.state, 'pending')
providerMode = 'delivered'
requeryMode = 'delivered'
const reconciled = await request(payHandler, { action: 'status', intent_id: pendingId, refresh: true })
assert.equal(reconciled.body.data.refreshed, true)
assert.equal(reconciled.body.data.intent.state, 'delivered')

// Temporary provider read failures must never manufacture a terminal review
// state. The paid intent remains reconcilable when the browser returns online.
providerMode = 'unknown'
const offlineQuote = await createQuote('bill:handler:quote:offline-resume')
const offlineId = offlineQuote.body.data.intent.id
await request(payHandler, { action: 'prepare', intent_id: offlineId })
const offlineConfirm = await request(payHandler, { action: 'confirm', intent_id: offlineId, tx_hash: `0x${'f'.repeat(64)}` })
assert.equal(offlineConfirm.body.data.intent.state, 'pending')
requeryMode = 'error'
for (let attempt = 0; attempt < 10; attempt += 1) {
  const offlineRefresh = await request(payHandler, { action: 'status', intent_id: offlineId, refresh: true })
  assert.equal(offlineRefresh.body.data.intent.state, 'pending')
}
providerMode = 'delivered'
requeryMode = 'delivered'
const resumed = await request(payHandler, { action: 'status', intent_id: offlineId, refresh: true })
assert.equal(resumed.body.data.intent.state, 'delivered')

// A final provider failure after a verified payment must route to refund review.
providerMode = 'denied'
const failedQuote = await createQuote('bill:handler:quote:0004')
const failedId = failedQuote.body.data.intent.id
await request(payHandler, { action: 'prepare', intent_id: failedId })
const failed = await request(payHandler, { action: 'confirm', intent_id: failedId, tx_hash: `0x${'d'.repeat(64)}` })
assert.equal(failed.body.data.intent.state, 'provider_failed_unverified')
requeryMode = 'failed'
const failedVerified = await request(payHandler, { action: 'status', intent_id: failedId, refresh: true })
assert.equal(failedVerified.statusCode, 200)
assert.equal(failedVerified.body.data.intent.state, 'refund_eligible')
requeryMode = 'delivered'
providerMode = 'delivered'

// Chain uncertainty is retryable and never invokes the provider.
verifyMode = 'pending'
const unverifiedQuote = await createQuote('bill:handler:quote:0005')
const unverifiedId = unverifiedQuote.body.data.intent.id
await request(payHandler, { action: 'prepare', intent_id: unverifiedId })
const callsBeforeUnverified = purchaseCalls
const unverified = await request(payHandler, { action: 'confirm', intent_id: unverifiedId, tx_hash: `0x${'e'.repeat(64)}` })
assert.equal(unverified.statusCode, 409)
assert.equal(unverified.body.error.code, 'CONFIRMATION_REQUIRED')
assert.equal(unverified.body.error.retryable, true)
assert.equal(purchaseCalls, callsBeforeUnverified)
assert.equal((await store.getOwnedIntent('did:privy:owner-1', unverifiedId)).txHash, '')
assert.equal((await store.getOwnedIntent('did:privy:owner-1', unverifiedId)).submittedTxHash, `0x${'e'.repeat(64)}`)
now += 60_001
verifyMode = 'finalizing'
const finalizing = await request(payHandler, { action: 'confirm', intent_id: unverifiedId, tx_hash: `0x${'e'.repeat(64)}` })
assert.equal(finalizing.body.error.reason, 'BILLS_PAYMENT_PENDING')
assert.equal(finalizing.body.error.retryable, true)
assert.equal((await executions.findByResource('did:privy:owner-1', unverifiedId))?.state, 'submitted')
assert.equal(purchaseCalls, callsBeforeUnverified)

const beforeReview=now
now+=25*60*60*1000
const missing=await request(payHandler,{action:'confirm',intent_id:unverifiedId,tx_hash:'0x'+'e'.repeat(64)})
assert.equal(missing.body.error.retryable,true)
assert.equal((await executions.findByResource('did:privy:owner-1',unverifiedId)).state,'needs_review')
assert.equal(purchaseCalls,callsBeforeUnverified)
verifyMode = 'success'
const lateReceipt={...dependencies,verifyTransfer:async input=>({...await dependencies.verifyTransfer(input),confirmedAt:new Date(beforeReview).toISOString()})}
const recovered = await confirmPocketBillPayment(lateReceipt, 'did:privy:owner-1', unverifiedId, `0x${'e'.repeat(64)}`)
assert.equal(recovered.state, 'delivered')
await syncBillExecution(dependencies,recovered)
assert.equal((await executions.findByResource('did:privy:owner-1',unverifiedId)).state,'completed')
now=beforeReview
assert.equal(purchaseCalls, callsBeforeUnverified + 1)
await confirmPocketBillPayment(dependencies, 'did:privy:owner-1', unverifiedId, `0x${'e'.repeat(64)}`)
assert.equal(purchaseCalls, callsBeforeUnverified + 1, 'Recovery cannot vend twice')

const forbidden = await request(payHandler, { action: 'status', intent_id: quoted.body.data.intent.id }, { owner: 'did:privy:other-owner' })
assert.equal(forbidden.statusCode, 403)
assert.equal(forbidden.body.error.code, 'FORBIDDEN')

providerBalance = 5000
const reserveBlocked = await createQuote('bill:handler:quote:0006')
assert.equal(reserveBlocked.statusCode, 503)
assert.equal(reserveBlocked.body.error.code, 'PROVIDER_UNAVAILABLE')
providerBalance = 2_000_000

const list = await request(payHandler, { action: 'list', limit: 100 })
assert.equal(list.statusCode, 200)
assert.ok(list.body.data.intents.length >= 5)
assert.ok(list.body.data.intents.every(intent => !('ownerId' in intent)))

console.log('Pocket Bills handler smoke test passed: auth, quotes, reserve, exact payment verification, atomic vending, idempotency, reconciliation, and refund routing are deterministic.')

// Uganda delivery value must never be mistaken for the provider's NGN charge.
now += 61_000
const ugProvider={...provider,
 listInternationalOperators:async country=>[{serviceId:`${country.toLowerCase()}-246`,name:country==='KE'?'Kenya Airtel':'Uganda Airtel',minimumAmount:null,maximumAmount:null,imageUrl:'https://vtpass.com/resources/images/operators/6.png'}],
 listInternationalVariations:async(_country,_operator,type)=>[{variationCode:type==='1'?'3028':'5200',name:type==='1'?'Enter flexible amount':'Daily 30MB Mobile Data',fixedPrice:type==='4',amount:250,minimum:50,maximum:500000,rate:0.3962,chargedAmount:99.03}],
 purchaseInternational:async input=>{ugPurchases++;assert.equal(input.international.deliveryAmount,'1000.00');assert.equal(input.phone,'256700000000');assert.equal(input.email,'owner@example.com');return{...providerResult(input,'delivered'),recipient:input.phone,amountNgn:396.2}}
}
let ugPurchases=0
const ugDeps={...dependencies,provider:ugProvider,config:{...config,environment:'live'}}
const ugQuote=createPocketBillsQuoteHandler(ugDeps),ugCatalog=createPocketBillsCatalogHandler(ugDeps)
// Limits must use the same destination, currency and operator as the purchase.
for(const [country,currency] of [['NG','NGN'],['UG','UGX'],['KE','KES']]){
 for(const category of ['airtime','data']){
  const calls=[]
  const limitsCatalog=createPocketBillsCatalogHandler({...ugDeps,
   store:{...ugDeps.store,consumeMutationLimit:async()=>{},readLimitUsage:async()=>({airtime:{remainingTodayUsd:1},otherBills:{remainingTodayUsd:1}})},
   provider:{...ugProvider,listInternationalVariations:async(c,op,type)=>{
    calls.push([c,op,type])
    const rate=c==='KE'?10:0.4
    return type==='1'?[{fixedPrice:false,minimum:50,maximum:500000,rate}]:
     [100,250].map(amount=>({fixedPrice:true,minimum:50,maximum:500000,amount,chargedAmount:amount*rate}))
   }}})
  const reply=await request(limitsCatalog,{}, {method:'GET',query:{category,country,limits:'true'}})
  assert.equal(reply.statusCode,200,country+' '+category)
  const limits=reply.body.data.limits
  assert.equal(limits.currency,currency)
  assert.equal(limits.country,country)
  assert.deepEqual(calls,country==='NG'?[]:[[country,'246',category==='airtime'?'1':'4']])
  if(country!=='NG'){
   const expected=category==='airtime'?(country==='KE'?140:3500):(country==='KE'?100:250)
   assert.equal(limits.services[0].availableMaximum,expected)
  }
 }
}
const ugInput={country:'UG',category:'airtime',service_id:'ug-246',phone:'0700000000',amount_local:'1000',amount_ngn:'0.01',payer_wallet:'0x2222222222222222222222222222222222222222'}
const ug=await request(ugQuote,ugInput,{idempotencyKey:'bill:uganda:quote:0001'})
assert.equal(ug.statusCode,200,JSON.stringify(ug.body));const ugIntent=ug.body.data.intent
assert.equal(ugIntent.amountNgn,'396.2');assert.equal(ugIntent.international.deliveryAmount,'1000.00');assert.equal(ugIntent.international.deliveryCurrency,'UGX');assert.equal('providerEmail' in ugIntent,false)
assert.ok(Number(ugIntent.platformFeeUsdc)>0)
const ugWrong=await request(ugQuote,{...ugInput,phone:'08100000000'},{idempotencyKey:'bill:uganda:phone:0001'});assert.equal(ugWrong.statusCode,400)
const ugTv=await request(ugCatalog,{}, {method:'GET',query:{category:'tv',country:'UG'}});assert.equal(ugTv.statusCode,400)
const ugWrongOperator=await request(ugQuote,{...ugInput,service_id:'ug-999'},{idempotencyKey:'bill:uganda:operator:1'});assert.equal(ugWrongOperator.statusCode,400)
const ugData=await request(ugQuote,{...ugInput,category:'data',variation_code:'5200'},{idempotencyKey:'bill:uganda:data:0001'});assert.equal(ugData.statusCode,200);assert.equal(ugData.body.data.intent.amountNgn,'99.03');assert.equal(ugData.body.data.intent.international.deliveryAmount,'250.00')
await request(createPocketBillsPayHandler(ugDeps),{action:'prepare',intent_id:ugIntent.id})
verifyMode='confirmed';const ugTx='0x'+'7a'.repeat(32)
await confirmPocketBillPayment(ugDeps,'did:privy:owner-1',ugIntent.id,ugTx)
await confirmPocketBillPayment(ugDeps,'did:privy:owner-1',ugIntent.id,ugTx)
assert.equal(ugPurchases,1);assert.equal((await store.getOwnedIntent('did:privy:owner-1',ugIntent.id)).state,'delivered')
console.log('PASS Uganda destination isolation, canonical phone, server pricing, platform fee, private provider email, data face value, and exactly-once delivery.')

// Asset-specific quotes and executions, independently of live rollout settings.
const priorUsdtBills = process.env.POCKET_USDT_BILLS_ENABLED
try {
 now += 120000
 const body={asset:'USDT',service_id:'mtn',phone:'08011111111',amount_ngn:'100',payer_wallet:'0x2222222222222222222222222222222222222222'}
 delete process.env.POCKET_USDT_BILLS_ENABLED
 assert.equal((await request(quoteHandler,body,{idempotencyKey:'bills-usdt-disabled-0001'})).statusCode,503)
 process.env.POCKET_USDT_BILLS_ENABLED='true'
 const quoted=await request(quoteHandler,body,{idempotencyKey:'bills-usdt-enabled-0001'})
 assert.equal(quoted.statusCode,200,JSON.stringify(quoted.body))
 assert.equal(quoted.body.data.intent.asset,'USDT')
 const execution=await executions.findByResource('did:privy:owner-1',quoted.body.data.intent.id,'bill_payment')
 assert.equal(execution.asset,'USDT');assert.equal(execution.token.chainId,8453)
 const mismatch=createPocketBillsQuoteHandler({...dependencies,readFxQuote:async()=>({currency:'NGN',rate:1400,expiresAt:now+60000})})
 assert.equal((await request(mismatch,body,{idempotencyKey:'bills-usdt-wrong-quote-0001'})).statusCode,503)
 assert.equal((await request(quoteHandler,{...body,asset:'BTC'},{idempotencyKey:'bills-invalid-asset-0001'})).statusCode,400)

 now += 86400000
 for (const asset of ['USDC','USDT']) for (const [category,fields] of [
 ['data',{service_id:'mtn-data',variation_code:'mtn-100mb-100',phone:'08011111111'}],
 ['tv',{service_id:'dstv',variation_code:'dstv-yanga',phone:'1212121212',contact_phone:'08011111111'}],
 ['electricity',{service_id:'ikeja-electric',variation_code:'prepaid',phone:'1111111111111',contact_phone:'08011111111',amount_ngn:'100'}]
 ]) {
  const result=await request(quoteHandler,{...body,...fields,asset,category},{idempotencyKey:'bill-parity-category-'+category+'-'+asset})
  assert.equal(result.statusCode,200,category+' '+asset+': '+JSON.stringify(result.body))
  assert.equal(result.body.data.intent.asset??'USDC',asset)
  const ledger=await executions.findByResource('did:privy:owner-1',result.body.data.intent.id,'bill_payment')
  assert.equal(ledger.asset,asset)
 }
 console.log('PASS data, TV and electricity quotes and payment ledger bind to selected USDC or USDT.')
 console.log('PASS USDT bills rollout gate, quote asset binding and USDT ledger identity.')
} finally {if(priorUsdtBills===undefined)delete process.env.POCKET_USDT_BILLS_ENABLED;else process.env.POCKET_USDT_BILLS_ENABLED=priorUsdtBills}

for(const category of ['electricity','tv']){
 const invalid=createPocketBillsVerifyHandler({...dependencies,provider:{...dependencies.provider,verifyCustomer:async()=>{throw new VtpassClientError({code:'VTPASS_CUSTOMER_NOT_VERIFIED',message:'This meter is not correct or is not a valid Ikeja Electric prepaid meter.',status:400})}}})
 const result=await request(invalid,{category,service_id:category==='tv'?'dstv':'ikeja-electric',billers_code:'12345678901',variation_code:'prepaid'})
 assert.equal(result.body.error.code,'VALIDATION_FAILED');assert.equal(result.body.error.reason,'VTPASS_CUSTOMER_NOT_VERIFIED');assert.equal(result.body.error.field,'billersCode');assert.equal(result.body.error.retryable,false)
}
const unavailable=createPocketBillsVerifyHandler({...dependencies,provider:{...dependencies.provider,verifyCustomer:async()=>{throw new VtpassClientError({code:'VTPASS_HTTP_ERROR',message:'Service unavailable',status:503,retryable:true})}}})
const outage=await request(unavailable,{category:'electricity',service_id:'ikeja-electric',billers_code:'12345678901',variation_code:'prepaid'})
assert.equal(outage.body.error.code,'PROVIDER_UNAVAILABLE');assert.equal(outage.body.error.retryable,true);assert.equal(outage.body.error.field,undefined)
console.log('PASS account mismatch is field validation; actual provider outage remains retryable.')
