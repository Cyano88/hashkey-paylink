import {readBankBand} from './pocket/bank-market.js'
import {createMerchantPayoutBudget} from './merchant-payout-budget.js'
import type {MerchantPaymentFees} from '../src/lib/merchantPaymentFees.js'
import { baseStablecoin, type BaseStablecoin } from '../src/lib/baseStablecoins.js'
import {usdtPayoutAllowed} from './pocket/usdt-payout-gate.js'
import { paycrestComplianceFields } from './paycrest-compliance-state.js'
import { updatePaycrestOrderStore, paycrestTransactionReferences } from './paycrest-order-state.js'
import type { Request, Response } from 'express'
import { xpaySenderFee, assertXPaySenderFee, assertPocketProfileFee } from './pocket/xpay-fee.js'
import { createHmac, timingSafeEqual } from 'crypto'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import { isAddress, parseUnits, formatUnits } from 'viem'
import { marketplaceBankCommission } from './marketplace/bank-commission.js'
import { hasRenderDurableStore, readDurableJson, mutateDurableJson, queryDurablePostgres } from './render-durable-store.js'
import { syncPosSettlementExecutionByResource } from './pocket/pos-payment-executions.js'

const STORE_PATH = process.env.PAYCREST_POS_STORE ?? './data/paycrest-pos-orders.json'
const STORE_KEY = (process.env.PAYCREST_POS_STORE_KEY ?? 'hashpaylink:paycrest-pos-orders').trim()
const IS_RENDER = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL)
const HAS_DURABLE_STORE = hasRenderDurableStore()

export type PaycrestOrderRecord = {
  merchant_fees?:MerchantPaymentFees
  merchant_net_fiat?:string
  intent_id: string
  paycrest_order_id: string
  merchant_id: string
  amount_ngn: string
  fiat_currency?: 'NGN' | 'UGX' | 'KES' | 'TZS'
  amount_usdc: string // Legacy numeric field; always read together with source_token.
  source_token?: BaseStablecoin
  source_network?: 'base'
  receive_address: string
  refund_address: string
  payer_email?: string
  payer_wallet?: string
  payer_name?: string
  source?: 'ngpos' | 'bank-receive' | 'bank-withdraw' | 'bank-send' | 'hosted-checkout'
  tx_hash?: string
  gateway_handoff_tx?: string // Verified deposit. Does not imply bank settlement or finality.
  funding_tx_hash?: string // Canonically verified customer funding; provider updates cannot replace it.
  provider_tx_hash?: string
  status: string
  status_detail?: 'under_review'
  refund_reason?: 'payer_mismatch' | 'payer_unverified'
  valid_until?: string
  bank_name?: string
  bank_last4?: string
  bank_account_name?: string
  destination_network?: string
  destination_address?: string
  provider_institution?: string
  provider_account_identifier?: string
  provider_account_name?: string
  provider_amount_to_transfer?: string
  provider_amount_paid?: string
  provider_amount_returned?: string
  provider_percent_settled?: string
  provider_currency?: string
  created_at: string
  updated_at: string
  raw?: unknown
}

type PaycrestStore = {
  orders: Record<string, PaycrestOrderRecord>
}

function paycrestBaseUrl() {
  return (process.env.PAYCREST_API_BASE ?? 'https://api.paycrest.io').replace(/\/+$/, '')
}

function paycrestApiKey() {
  return process.env.PAYCREST_API_KEY?.trim() || ''
}

function paycrestWebhookSecret() {
  return process.env.PAYCREST_WEBHOOK_SECRET?.trim() || process.env.PAYCREST_API_SECRET?.trim() || ''
}

export function isPaycrestConfigured() {
  return Boolean(paycrestApiKey())
}

export type PaycrestInstitution = {
  code: string
  name: string
  type?: string
}

export class PaycrestRequestError extends Error {
  constructor(message: string, public readonly status: number, public readonly code = 'PAYCREST_REQUEST_FAILED') {
    super(message)
    this.name = 'PaycrestRequestError'
  }
}

export function isPaycrestAmountUnavailable(reason: unknown) {
  if (!(reason instanceof PaycrestRequestError)) return false
  return reason.status === 404
    || ((reason.status === 400 || reason.status === 503) && /amount|limit|liquidity|no provider|provider.*available/i.test(reason.message))
}

function unwrapData<T = any>(body: any): T {
  if (body && typeof body === 'object' && 'data' in body && body.data != null) return body.data as T
  return body as T
}

function firstText(...values: unknown[]) {
  for (const value of values) {
    const text = String(value ?? '').trim()
    if (text) return text
  }
  return ''
}

function decimalText(value: unknown) {
  const text = String(value ?? '').trim()
  return /^\d+(?:\.\d+)?$/.test(text) ? text : ''
}

function addDecimalStrings(...values: unknown[]) {
  const parsed = values.map(decimalText).filter(Boolean)
  if (!parsed.length) return ''
  const scale = Math.max(...parsed.map((value) => (value.split('.')[1] ?? '').length), 6)
  const total = parsed.reduce((sum, value) => {
    const [whole, fraction = ''] = value.split('.')
    return sum + BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0').slice(0, scale) || '0')
  }, 0n)
  const whole = total / 10n ** BigInt(scale)
  const fraction = (total % (10n ** BigInt(scale))).toString().padStart(scale, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

function payableCryptoAmount(data: any) {
  const explicit = firstText(
    data?.amountToPay,
    data?.amount_to_pay,
    data?.totalAmount,
    data?.total_amount,
    data?.amountDue,
    data?.amount_due,
    data?.source?.amount,
    data?.sourceAmount,
    data?.source_amount,
  )
  if (explicit) return explicit
  const amount = decimalText(data?.amount)
  if (!amount) return ''
  return addDecimalStrings(amount, data?.senderFee, data?.transactionFee)
}

async function paycrestFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const apiKey = paycrestApiKey()
  if (!apiKey) throw new Error('PAYCREST_API_KEY is required for Paycrest XPay off-ramp.')
  let response: Awaited<ReturnType<typeof fetch>>
  try {
    response = await fetch(`${paycrestBaseUrl()}${path}`, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(20_000),
      headers: {
        'API-Key': apiKey,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
    })
  } catch (reason) {
    const timedOut = reason instanceof Error && /abort|timeout/i.test(`${reason.name} ${reason.message}`)
    throw new PaycrestRequestError(timedOut ? 'Paycrest did not respond in time.' : 'Paycrest is temporarily unreachable.', 503, 'PAYCREST_UNAVAILABLE')
  }
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    const validationRows = Array.isArray((body as any).errors)
      ? (body as any).errors
      : Array.isArray((body as any).data)
        ? (body as any).data
        : (body as any).data && typeof (body as any).data === 'object' && typeof (body as any).data.message === 'string'
          ? [(body as any).data]
          : []
    const validation = validationRows.length
      ? validationRows.map((item: any) => {
          const field = firstText(item?.field, item?.path)
          const detail = firstText(item?.message, item?.msg, item)
          return field && detail ? `${field}: ${detail}` : detail
        }).filter(Boolean).join('; ')
      : firstText((body as any).details, (body as any).detail)
    const message = firstText(validation, (body as any).error, (body as any).message, 'Paycrest request failed.')
    // An HTTP status alone cannot distinguish a bad pairing from a provider outage.
    if (path === '/v2/verify-account' && [400,404,422].includes(response.status)) {
      const detail = message.trim().replace(/^account(?:Identifier|Number)\s*:\s*/i, '')
      if (/^(?:the )?account number (?:does not|doesn't) match (?:the )?(?:selected )?(?:bank|institution)[.!]?$/i.test(detail)) {
        throw new PaycrestRequestError(message,response.status,'BANK_ACCOUNT_MISMATCH')
      }
      if (/^(?:(?:bank )?account(?: number)? (?:was )?not found|invalid (?:bank )?account(?: number)?)[.!]?$/i.test(detail)) {
        throw new PaycrestRequestError(message,response.status,'BANK_ACCOUNT_INVALID')
      }
    }
    throw new PaycrestRequestError(message, response.status, response.status === 404 || response.status === 503 ? 'PAYCREST_ROUTE_UNAVAILABLE' : 'PAYCREST_REQUEST_FAILED')
  }
  return unwrapData<T>(body)
}

async function readStore(): Promise<PaycrestStore> {
  if (HAS_DURABLE_STORE) {
    const remote = await readDurableJson<Partial<PaycrestStore>>(STORE_KEY)
    return { orders: remote?.orders ?? {} }
  }
  if (IS_RENDER) throw new Error('Durable Paycrest storage is unavailable.')
  try { return { orders: (JSON.parse(await readFile(resolve(STORE_PATH), 'utf8')) as Partial<PaycrestStore>).orders ?? {} } }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {orders:{}}; throw error }
}

let localOrderWrites: Promise<unknown> = Promise.resolve()
async function persistPaycrestOrder(record: PaycrestOrderRecord, allowReplacement = false): Promise<PaycrestOrderRecord> {
  if (HAS_DURABLE_STORE) {
    if (allowReplacement && record.source === 'bank-withdraw' && record.intent_id && record.paycrest_order_id) {
      const {insertOrder} = await import('./pocket/bank-review-storage.js')
      const aliases = {[record.intent_id]: record, [record.paycrest_order_id]: record}
      const inserted = await queryDurablePostgres(insertOrder, [STORE_KEY, JSON.stringify(aliases), Object.keys(aliases)])
      if (inserted.rowCount === 1) return record
    }
    const saved = await mutateDurableJson<PaycrestStore>(STORE_KEY, current => updatePaycrestOrderStore(current,record,allowReplacement))
    // Downstream execution/receipt updates must follow the active quote, even when an old provider order reports late.
    return saved.orders[record.intent_id]
  }
  if (IS_RENDER) throw new Error('Durable Paycrest storage is unavailable.')
  const task = localOrderWrites.then(async () => {
    const saved = updatePaycrestOrderStore(await readStore(),record,allowReplacement)
    const path=resolve(STORE_PATH)
    await mkdir(dirname(path),{recursive:true})
    await writeFile(path,JSON.stringify(saved,null,2)+'\n','utf8')
    // Downstream execution/receipt updates must follow the active quote, even when an old provider order reports late.
    return saved.orders[record.intent_id]
  })
  localOrderWrites=task.catch(()=>undefined)
  return task
}

export async function verifyPaycrestAccount(input: { institution: string; accountIdentifier: string; currency?: 'NGN' | 'UGX' | 'KES' | 'TZS' }) {
  const data = await paycrestFetch<any>('/v2/verify-account', {
    method: 'POST',
    body: JSON.stringify({
      institution: input.institution,
      accountIdentifier: input.accountIdentifier,
    }),
  })
  return firstText(data?.accountName, data?.account_name, data?.name, data)
}

export async function listPaycrestInstitutions(currency = 'NGN'): Promise<PaycrestInstitution[]> {
  const normalizedCurrency = currency.trim().toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'NGN'
  const data = await paycrestFetch<any>(`/v2/institutions/${encodeURIComponent(normalizedCurrency)}`, { method: 'GET' })
  const rows = Array.isArray(data)
    ? data
    : Array.isArray(data?.institutions)
      ? data.institutions
      : Array.isArray(data?.items)
        ? data.items
        : []

  return rows
    .map((row: any) => {
      const code = firstText(row?.code, row?.institution, row?.id).toUpperCase()
      const name = firstText(row?.name, row?.displayName, row?.display_name, row?.label)
      const type = firstText(row?.type, row?.channel)
      return code && name ? { code, name, type: type || undefined } : null
    })
    .filter(Boolean) as PaycrestInstitution[]
}

export async function getPaycrestOfframpRate(input: { network?: string; token?: string; fiat?: string; amount?: string } = {}) {
  const network = (input.network ?? 'base').trim().toLowerCase()
  const token = (input.token ?? 'USDC').trim().toUpperCase()
  const fiat = (input.fiat ?? 'NGN').trim().toUpperCase()
  const amount = decimalText(input.amount) || '1'
  const data = await paycrestFetch<any>(`/v2/rates/${encodeURIComponent(network)}/${encodeURIComponent(token)}/${encodeURIComponent(amount)}/${encodeURIComponent(fiat)}?side=sell`, { method: 'GET' })
  const rate = Number(firstText(data?.sell?.rate, data?.rate, data?.sellRate, data?.sell_rate))
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Paycrest did not return a valid NGN rate.')
  return rate
}

export type PaycrestOfframpAvailability = {
  requestedUsdc: string
  availableUsdc: string
  rate: number
  exact: boolean
}

function usdcUnits(value: string) {
  const normalized = decimalText(value)
  if (!normalized) return 0n
  const [whole, fraction = ''] = normalized.split('.')
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0').slice(0, 6))
}

function unitsToUsdc(value: bigint) {
  const whole = value / 1_000_000n
  const fraction = (value % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

export async function resolvePaycrestOfframpAvailability(input: {
  amount: string
  network?: string
  token?: string
  fiat?: string
  maxProbes?: number
  readBand?: typeof readBankBand
  quote?: typeof getPaycrestOfframpRate
}): Promise<PaycrestOfframpAvailability> {
  const requestedUnits = usdcUnits(input.amount)
  if (requestedUnits <= 0n) throw new Error('Enter a valid USDC payout amount.')
  const requestedUsdc = unitsToUsdc(requestedUnits)
  const quote = input.quote ?? getPaycrestOfframpRate
  const quoteAmount = (amount: string) => quote({ network: input.network, token: input.token, fiat: input.fiat, amount })
  try {
    return { requestedUsdc, availableUsdc: requestedUsdc, rate: await quoteAmount(requestedUsdc), exact: true }
  } catch (reason) {
    if (!isPaycrestAmountUnavailable(reason)) throw reason
  }

  const fiat=(input.fiat || 'NGN').toUpperCase()
  const band=(input.network??'base').toLowerCase()==='base'
    ? await (input.readBand??readBankBand)(fiat,(input.token??'USDC').toUpperCase()) : undefined
  const minimumUnits = band ? usdcUnits(band) : 1n
  if (requestedUnits < minimumUnits) {
    // Report a current boundary only after both sides are checked on this corridor.
    // Failure to verify it remains an availability error, never an invented limit.
    let minimumRate = 0, belowUnavailable = false
    try {
      minimumRate = await quoteAmount(unitsToUsdc(minimumUnits))
      try { await quoteAmount(unitsToUsdc(minimumUnits - 1n)) }
      catch (reason) { if (!isPaycrestAmountUnavailable(reason)) throw reason; belowUnavailable = true }
    } catch { /* Provider outage: keep the original availability result. */ }
    if (minimumRate > 0 && belowUnavailable) {
      const currency = (input.fiat || 'NGN').toUpperCase()
      const scale=currency==='UGX'?1:100
      const minimumFiat = Math.ceil(Number(unitsToUsdc(minimumUnits))*minimumRate*scale-1e-9)/scale
      throw Object.assign(new Error(`Minimum bank transfer is ${currency} ${minimumFiat.toLocaleString('en-NG', {minimumFractionDigits:2,maximumFractionDigits:2})} at the current rate. Fees are additional.`), {status:400,code:'BANK_AMOUNT_BELOW_MINIMUM',minimumFiat,currency})
    }
  }
  if (requestedUnits <= minimumUnits) throw new PaycrestRequestError('No provider is available for this payout amount.', 404, 'PAYCREST_ROUTE_UNAVAILABLE')
  let unavailableUnits = requestedUnits
  let availableUnits = 0n
  let availableRate = 0
  let probes = 0
  const maxProbes = Math.max(3, Math.min(10, input.maxProbes ?? 8))

  while (probes < maxProbes && unavailableUnits > minimumUnits && availableUnits === 0n) {
    const candidateUnits = unavailableUnits / 2n < minimumUnits ? minimumUnits : unavailableUnits / 2n
    probes += 1
    try {
      availableRate = await quoteAmount(unitsToUsdc(candidateUnits))
      availableUnits = candidateUnits
    } catch (reason) {
      if (!isPaycrestAmountUnavailable(reason)) throw reason
      unavailableUnits = candidateUnits
      if (candidateUnits === minimumUnits) break
    }
  }
  if (availableUnits === 0n) throw new PaycrestRequestError('No provider is available for this payout amount.', 404, 'PAYCREST_ROUTE_UNAVAILABLE')

  while (probes < maxProbes && unavailableUnits - availableUnits > 1_000_000n) {
    const candidateUnits = availableUnits + (unavailableUnits - availableUnits) / 2n
    probes += 1
    try {
      availableRate = await quoteAmount(unitsToUsdc(candidateUnits))
      availableUnits = candidateUnits
    } catch (reason) {
      if (!isPaycrestAmountUnavailable(reason)) throw reason
      unavailableUnits = candidateUnits
    }
  }

  const conservativeUnits = availableUnits >= 1_000_000n ? (availableUnits / 1_000_000n) * 1_000_000n : availableUnits
  const availableUsdc = unitsToUsdc(conservativeUnits)
  if (conservativeUnits !== availableUnits) availableRate = await quoteAmount(availableUsdc)
  return { requestedUsdc, availableUsdc, rate: availableRate, exact: false }
}

export async function getPaycrestOnrampRate(input: { network?: string; token?: string; fiat?: string; amount?: string } = {}) {
  const network = (input.network ?? 'base').trim().toLowerCase()
  const token = (input.token ?? 'USDC').trim().toUpperCase()
  const fiat = (input.fiat ?? 'NGN').trim().toUpperCase()
  const amount = decimalText(input.amount) || '1'
  const data = await paycrestFetch<any>(`/v2/rates/${encodeURIComponent(network)}/${encodeURIComponent(token)}/${encodeURIComponent(amount)}/${encodeURIComponent(fiat)}?side=buy`, { method: 'GET' })
  const rate = Number(firstText(data?.buy?.rate, data?.rate, data?.buyRate, data?.buy_rate))
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('Paycrest did not return a valid NGN onramp rate.')
  return rate
}

export async function createPaycrestOfframpOrder(input: {
  intentId: string
  merchantId: string
  amountNgn: string
  estimatedAmountUsdc: string
  token?: BaseStablecoin
  fiatCurrency?: 'NGN' | 'UGX' | 'KES' | 'TZS'
  bankCode: string
  accountNumber: string
  accountName: string
  bankName?: string
  refundAddress: string
  payerEmail?: string
  payerWallet?: string
  payerName?: string
  source?: 'ngpos' | 'bank-receive' | 'bank-withdraw' | 'hosted-checkout'
  memo?: string
  referenceSuffix?: string
  paymentExpiresAt?: string
  unifiedXPay?: boolean
}, mark?: (stage: string) => void) {
  if(input.paymentExpiresAt&&(!Number.isFinite(Date.parse(input.paymentExpiresAt))||Date.parse(input.paymentExpiresAt)<=Date.now()))throw Object.assign(Error('Payment session expired. Reopen the QR to start again.'),{status:410})
  const token = baseStablecoin(input.token)
  if (token === 'USDT') {
    if (!usdtPayoutAllowed({wallet:input.payerWallet,account:input.accountNumber,bankCode:input.bankCode,amount:input.amountNgn})) throw Error('USDT bank payouts are not available yet.')
    if ((input.fiatCurrency || 'NGN') !== 'NGN') throw Error('USDT bank payouts currently support Nigeria only.')
    if (input.source !== 'bank-withdraw') throw Error('USDT is only available for direct bank payouts.')
    const {readPaycrestBaseUsdtSupport}=await import('./paycrest-usdt.js')
    await readPaycrestBaseUsdtSupport()
  }
  if (!isAddress(input.refundAddress)) throw new Error('A valid Circle refund wallet is required.')
  const referenceSuffix = String(input.referenceSuffix ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20)
  const reference = `${input.source === 'hosted-checkout' ? 'checkout' : 'ngpos'}-${input.intentId}${referenceSuffix ? `-${referenceSuffix}` : ''}`.slice(0, 90)
  const senderFeePercent = process.env.PAYCREST_SENDER_FEE_PERCENT?.trim()
  const payload: Record<string, unknown> = {
    amount: input.amountNgn,
    amountIn: 'fiat',
    source: {
      type: 'crypto',
      currency: token,
      network: 'base',
      refundAddress: input.refundAddress,
    },
    destination: {
      type: 'fiat',
      currency: input.fiatCurrency ?? 'NGN',
      recipient: {
        institution: input.bankCode,
        accountIdentifier: input.accountNumber,
        accountName: input.accountName,
        memo: input.memo || 'Hash PayLink',
      },
    },
    reference,
  }
  // Pocket bank transfers inherit the Paycrest trading profile, including its fee cap.
  const merchantPaid=input.source==='hosted-checkout'||input.source==='ngpos'
  const profileFee = input.source === 'bank-withdraw'
  const checkoutFee = merchantPaid || input.unifiedXPay
  if (profileFee) payload.transactionFeePayer = 'customer'
  else if (checkoutFee) Object.assign(payload, xpaySenderFee())
  else if (senderFeePercent) payload.senderFeePercent = senderFeePercent

  const create = (ref:string) => paycrestFetch<any>('/v2/sender/orders', {
    method:'POST', body: JSON.stringify({...payload,reference:ref})
  })
  let data = await create(reference).catch(async error => {
    if (!profileFee || referenceSuffix || !(error instanceof PaycrestRequestError) ||
        !/reference already exists/i.test(error.message)) throw error
    const {renewExpiredBankReference} = await import('./pocket/bank-renewal.js')
    return renewExpiredBankReference({
      reference, amount:input.amountNgn, token, currency:input.fiatCurrency ?? 'NGN',
      refundAddress:input.refundAddress, bankCode:input.bankCode, accountNumber:input.accountNumber
    }, ref => paycrestFetch('/v2/sender/orders/'+encodeURIComponent(ref),{method:'GET'}), async ref => {
      if (await getPaycrestPosOrder(input.intentId)) throw Object.assign(Error('This transfer has already been prepared. Reopen the review.'),{status:409})
      return create(ref)
    })
  })
  mark?.('providerOrder')
  let merchantBudget:Awaited<ReturnType<typeof createMerchantPayoutBudget>>|undefined
  if(merchantPaid){merchantBudget=await createMerchantPayoutBudget(input.estimatedAmountUsdc,payload,data,body=>paycrestFetch<any>('/v2/sender/orders',{method:'POST',body:JSON.stringify(body)}));data=merchantBudget.data}
  else if (profileFee) assertPocketProfileFee(data, token)
  else if (checkoutFee) assertXPaySenderFee(data)
  if (token === 'USDT' && (data?.source?.currency !== token || data?.source?.network !== 'base')) throw Error('Paycrest payout asset could not be verified.')
  const providerAccount = data?.providerAccount ?? data?.provider_account ?? {}
  const receiveAddress = firstText(providerAccount.receiveAddress, providerAccount.receive_address)
  if (!isAddress(receiveAddress)) throw new Error('Paycrest did not return a valid Base receive address.')

  const amountUsdc = profileFee
    ? decimalText(providerAccount.amountToTransfer ?? providerAccount.amount_to_transfer)
    : payableCryptoAmount(data)
  if (!amountUsdc || Number(amountUsdc) <= 0) {
    throw new Error(`Paycrest did not return the exact ${token} amount to collect.`)
  }

  const now = new Date().toISOString()
  const record: PaycrestOrderRecord = {
    ...(merchantBudget?{merchant_fees:merchantBudget.fees,merchant_net_fiat:merchantBudget.netFiat}:{}),
    intent_id: input.intentId,
    paycrest_order_id: firstText(data?.id, data?.orderId, data?.order_id),
    merchant_id: input.merchantId,
    amount_ngn: input.amountNgn,
    fiat_currency: input.fiatCurrency ?? 'NGN',
    amount_usdc: amountUsdc,
    source_token: token, source_network: 'base',
    receive_address: receiveAddress,
    refund_address: input.refundAddress,
    payer_email: input.payerEmail,
    payer_wallet: input.payerWallet || input.refundAddress,
    payer_name: input.payerName || input.memo,
    source: input.source,
    status: firstText(data?.status, 'initiated'),
    valid_until: input.paymentExpiresAt ? new Date(Math.min(Date.parse(input.paymentExpiresAt),Date.parse(firstText(providerAccount.validUntil, providerAccount.valid_until))||Infinity)).toISOString() : firstText(providerAccount.validUntil, providerAccount.valid_until),
    bank_name: input.bankName,
    bank_last4: input.accountNumber.slice(-4),
    bank_account_name: input.accountName,
    created_at: now,
    updated_at: now,
    raw: data,
  }
  if (!record.paycrest_order_id) throw new Error('Paycrest did not return an order id.')

  Object.assign(record, await persistPaycrestOrder(record, true))
  await syncPosSettlementExecutionByResource(record)
  return record
}

export async function createPaycrestOnrampOrder(input: {
  intentId: string
  merchantId: string
  amountNgn: string
  destinationNetwork: string
  destinationAddress: string
  refundBankCode: string
  refundAccountNumber: string
  refundAccountName: string
  refundBankName?: string
  payerEmail?: string
  payerName?: string
}) {
  if (!isAddress(input.destinationAddress)) throw new Error('A valid USDC recipient wallet is required.')
  const network = input.destinationNetwork.trim().toLowerCase()
  if (network !== 'base' && network !== 'polygon') throw new Error('Bank-to-USDC currently supports Base and Polygon USDC.')
  const onrampRate = await getPaycrestOnrampRate({ network, token: 'USDC', fiat: 'NGN', amount: '1' })
  const estimatedAmountUsdc = (Number(input.amountNgn) / onrampRate).toFixed(6).replace(/\.?0+$/, '')
  if (!estimatedAmountUsdc || Number(estimatedAmountUsdc) <= 0) throw new Error('Paycrest did not return a usable Base USDC quote.')
  const reference = `banksend-${input.intentId}`.slice(0, 90)
  const senderFeePercent = process.env.PAYCREST_SENDER_FEE_PERCENT?.trim()
  const payload: Record<string, unknown> = {
    amount: input.amountNgn,
    amountIn: 'fiat',
    source: {
      type: 'fiat',
      currency: 'NGN',
      refundAccount: {
        institution: input.refundBankCode,
        accountIdentifier: input.refundAccountNumber,
        accountName: input.refundAccountName,
      },
    },
    destination: {
      type: 'crypto',
      currency: 'USDC',
      recipient: {
        address: input.destinationAddress,
        network,
      },
    },
    reference,
    rate: onrampRate.toFixed(8).replace(/\.?0+$/, ''),
  }
  if (senderFeePercent) payload.senderFeePercent = senderFeePercent

  const data = await paycrestFetch<any>('/v2/sender/orders', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  const providerAccount = data?.providerAccount ?? data?.provider_account ?? {}
  const institution = firstText(providerAccount.institution, providerAccount.bankName, providerAccount.bank_name)
  const accountIdentifier = firstText(providerAccount.accountIdentifier, providerAccount.account_identifier, providerAccount.accountNumber, providerAccount.account_number)
  const accountName = firstText(providerAccount.accountName, providerAccount.account_name)
  const amountToTransfer = decimalText(providerAccount.amountToTransfer ?? providerAccount.amount_to_transfer) || decimalText(input.amountNgn)
  if (!institution || !accountIdentifier || !accountName || !amountToTransfer) {
    throw new Error('Paycrest did not return complete bank transfer instructions.')
  }

  const now = new Date().toISOString()
  const record: PaycrestOrderRecord = {
    intent_id: input.intentId,
    paycrest_order_id: firstText(data?.id, data?.orderId, data?.order_id),
    merchant_id: input.merchantId,
    amount_ngn: input.amountNgn,
    amount_usdc: firstText(data?.amountOut, data?.amount_out, estimatedAmountUsdc),
    receive_address: input.destinationAddress,
    refund_address: '',
    payer_email: input.payerEmail,
    payer_name: input.payerName,
    source: 'bank-send',
    status: firstText(data?.status, 'initiated'),
    valid_until: firstText(providerAccount.validUntil, providerAccount.valid_until),
    bank_name: input.refundBankName,
    bank_last4: input.refundAccountNumber.slice(-4),
    bank_account_name: input.refundAccountName,
    destination_network: network,
    destination_address: input.destinationAddress,
    provider_institution: institution,
    provider_account_identifier: accountIdentifier,
    provider_account_name: accountName,
    provider_amount_to_transfer: amountToTransfer,
    provider_amount_paid: firstText(data?.amountPaid, data?.amount_paid),
    provider_amount_returned: firstText(data?.amountReturned, data?.amount_returned),
    provider_percent_settled: firstText(data?.percentSettled, data?.percent_settled),
    provider_currency: firstText(providerAccount.currency, 'NGN'),
    created_at: now,
    updated_at: now,
    raw: data,
  }
  if (!record.paycrest_order_id) throw new Error('Paycrest did not return an order id.')

  Object.assign(record, await persistPaycrestOrder(record, true))
  return record
}

export async function getPaycrestPosOrder(id: string) {
  if (HAS_DURABLE_STORE) return (await readDurableJson<PaycrestOrderRecord>(STORE_KEY, ['orders', id])) ?? null
  const store = await readStore()
  return store.orders[id] ?? null
}

// Allowance release requires durable provider state; a stale file fallback must
// never restore spending capacity. Read the store once for all current charges.
export async function getDurablePaycrestPosOrders(ids: string[], scope?: 'bank') {
  if (!ids.length) return []
  if (ids.length === 1) {
    const order = await readDurableJson<PaycrestOrderRecord>(STORE_KEY, ['orders', ids[0]])
    return order ? [order] : []
  }
  if (scope === 'bank' && HAS_DURABLE_STORE) {
    const {bankAllowanceOrders} = await import('./pocket/bank-review-storage.js')
    const {rows} = await queryDurablePostgres<{item:PaycrestOrderRecord}>(bankAllowanceOrders,[STORE_KEY,ids])
    return rows.flatMap(row => row.item ? [row.item] : [])
  }
  const store = await readDurableJson<Partial<PaycrestStore>>(STORE_KEY)
  return ids.flatMap(id => store?.orders?.[id] ? [store.orders[id]] : [])
}

export async function listRecipientOrders(merchantIds: string[]) {
  if (!HAS_DURABLE_STORE) return listPaycrestPosOrdersForMerchants(merchantIds)
  const wanted = [...new Set(merchantIds.map(id => id.trim()).filter(Boolean))]
  if (!wanted.length) return []
  const {recipientOrderQuery} = await import('./pocket/bank-recipient-storage.js')
  type Summary = Pick<PaycrestOrderRecord,'merchant_id'|'intent_id'|'paycrest_order_id'|'tx_hash'|'created_at'|'updated_at'>
  const {rows} = await queryDurablePostgres<Summary>(recipientOrderQuery(wanted.length),[STORE_KEY,wanted])
  return uniqueMerchantOrders(rows)
}

export async function listPaycrestPosOrdersForMerchants(merchantIds: string[]) {
  const wanted = new Set(merchantIds.map(id => id.trim()).filter(Boolean))
  if (!wanted.size) return []
  const store = await readStore()
  return uniqueMerchantOrders(Object.values(store.orders).filter(order => wanted.has(order.merchant_id)))
}

function uniqueMerchantOrders<T extends Pick<PaycrestOrderRecord,'intent_id'|'paycrest_order_id'|'created_at'|'updated_at'>>(orders: T[]) {
  const seen = new Set<string>()
  return orders.filter(order => {
      const key = order.intent_id || order.paycrest_order_id
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => new Date(b.updated_at || b.created_at).getTime() - new Date(a.updated_at || a.created_at).getTime())
}

export async function markPaycrestPosPayment(input: { id: string; txHash: string; payerEmail?: string; payerWallet?: string }) {
  const store = await readStore()
  const record = store.orders[input.id]
  if (!record) return null
  const updated = {
    ...record,
    tx_hash: input.txHash,
    funding_tx_hash: input.txHash,
    payer_email: input.payerEmail || record.payer_email,
    payer_wallet: input.payerWallet || record.payer_wallet,
    updated_at: new Date().toISOString(),
  }
  Object.assign(updated, await persistPaycrestOrder(updated))
  await syncPosSettlementExecutionByResource(updated)
  if (updated.source === 'hosted-checkout') {
    const { markHostedCheckoutNairaPayout } = await import('./hosted-checkouts.js')
    await markHostedCheckoutNairaPayout({ intentId: updated.intent_id, status: updated.status }).catch(error => {
      console.error('[paycrest-status] hosted checkout update failed:', error instanceof Error ? error.message : String(error))
    })
  }
  return updated
}

// Support receives this ID only from an authenticated, owned activity row.
// This path reads provider evidence without refreshing orders or executing settlement hooks.
export async function readPaycrestSupportStatus(providerOrderId:string) {
  if(!/^[a-zA-Z0-9_-]{6,120}$/.test(providerOrderId))throw new Error('Invalid payout reference.')
  const data=await paycrestFetch<any>('/v2/sender/orders/'+encodeURIComponent(providerOrderId),{method:'GET',signal:AbortSignal.timeout(8000)})
  const id=firstText(data?.id,data?.orderId,data?.order_id)
  if(id!==providerOrderId)throw new Error('Payout reference did not match.')
  const status=firstText(data?.status).toLowerCase()
  if(!['initiated','pending','processing','deposited','settling','settled','failed','expired','refunded','refunding','cancelled'].includes(status))throw new Error('Payout status is not recognized.')
  return {status,checkedAt:Date.now()}
}

// The order-by-ID endpoint requires the provider UUID. Search does not
// guarantee matching merchant references, so check a bounded on-ramp page.
export async function findRecentPersonalOrder(reference:string){
  if(!/^pcng-[a-f0-9]{32}$/.test(reference))throw Error('Invalid transfer reference.')
  const data=await paycrestFetch<{orders?:{reference?:string;id?:string}[]}>(
    '/v2/sender/orders?direction=onramp&page=1&pageSize=50',
    {method:'GET',redirect:'error',signal:AbortSignal.timeout(8000)})
  const matches=data?.orders?.filter(o=>o.reference===reference)
  if(matches?.length!==1||!matches[0].id)return null
  const raw=await readPaycrestOrderSnapshot(matches[0].id) as {reference?:string}
  return raw.reference===reference?raw:null
}

/** Fresh authenticated provider read for strict adapters. No cached fallback,
 * order creation, ledger mutation or existing checkout lifecycle update. */
export async function readPaycrestOrderSnapshot(providerOrderId:string):Promise<unknown> {
  if(!/^[a-zA-Z0-9_-]{6,120}$/.test(providerOrderId))throw new Error('Invalid payout reference.')
  const data=await paycrestFetch<any>('/v2/sender/orders/'+encodeURIComponent(providerOrderId),{method:'GET',signal:AbortSignal.timeout(8000)})
  if(data?.id!==providerOrderId)throw new Error('Payout reference did not match.')
  return data
}

// Record a verified Gateway deposit for Activity without completing the payout.
export async function recordGatewayBankHandoff(id:string,providerId:string,tx:string) {
  const order=await getPaycrestPosOrder(id)
  if(!order||order.source!=='bank-withdraw'||order.intent_id!==id||order.paycrest_order_id!==providerId||
     !/^0x[a-f0-9]{64}$/.test(tx)||[order.gateway_handoff_tx,order.funding_tx_hash].some(hash=>hash&&hash!==tx))
    throw Error('Bank deposit mismatch')
  const active=['initiated','created','pending','processing','deposited','fulfilling','fulfilled','validated','settling']
  if(!active.includes(order.status))return false
  if(order.gateway_handoff_tx===tx&&order.tx_hash===tx)return true
  const status=['initiated','created','pending','processing'].includes(order.status)?'deposited':order.status
  const incoming={...order,status,tx_hash:tx,gateway_handoff_tx:tx,updated_at:new Date().toISOString()}
  if(HAS_DURABLE_STORE && id!==providerId){
    const {updateBankHandoff}=await import('./pocket/bank-review-storage.js')
    const aliases=updatePaycrestOrderStore({orders:{[id]:order,[providerId]:order}},incoming).orders
    const updated=await queryDurablePostgres(updateBankHandoff,[STORE_KEY,id,providerId,JSON.stringify(order),JSON.stringify(aliases)])
    if(updated.rowCount===1){
      const current=aliases[id]
      return current.gateway_handoff_tx===tx&&current.tx_hash===tx&&active.includes(current.status)
    }
  }
  const saved=await persistPaycrestOrder(incoming)
  return saved.paycrest_order_id===providerId&&saved.gateway_handoff_tx===tx&&saved.tx_hash===tx&&active.includes(saved.status)
}

// Persist provider settlement for Activity. Gateway finality separately owns funding_tx_hash.
export async function recordGatewayBankSettlement(id:string,detail:{id:string;status:string},tx:string) {
  const order=await getPaycrestPosOrder(id)
  if(!order||order.source!=='bank-withdraw'||order.paycrest_order_id!==detail.id||detail.status!=='settled'||
    !/^0x[a-f0-9]{64}$/.test(tx)||(order.funding_tx_hash&&order.funding_tx_hash!==tx))throw Error('Bank settlement mismatch')
  const saved=order.status==='settled'&&order.tx_hash===tx?order:await persistPaycrestOrder({...order,status:'settled',tx_hash:tx,updated_at:new Date().toISOString()})
  if(saved.paycrest_order_id!==detail.id||saved.tx_hash!==tx||saved.status!=='settled')throw Error('Bank settlement changed')
}

export async function refreshPaycrestOrderStatus(id: string) {
  const record = await getPaycrestPosOrder(id)
  if (!record) return null
  const data = await paycrestFetch<any>(`/v2/sender/orders/${encodeURIComponent(record.paycrest_order_id)}`, { method: 'GET' })
  const status = firstText(data?.status, record.status)
  const updated = {
    ...record,
    ...paycrestComplianceFields(data),
    status,
    ...paycrestTransactionReferences(record,data),
    provider_amount_paid: firstText(data?.amountPaid, data?.amount_paid, record.provider_amount_paid),
    provider_amount_returned: firstText(data?.amountReturned, data?.amount_returned, record.provider_amount_returned),
    provider_percent_settled: firstText(data?.percentSettled, data?.percent_settled, record.provider_percent_settled),
    raw: data,
    updated_at: new Date().toISOString(),
  }
  Object.assign(updated, await persistPaycrestOrder(updated))
  await syncPosSettlementExecutionByResource(updated)
  if (updated.source === 'hosted-checkout') {
    const { markHostedCheckoutNairaPayout } = await import('./hosted-checkouts.js')
    await markHostedCheckoutNairaPayout({ intentId: updated.intent_id, status: updated.status }).catch(error => {
      console.error('[paycrest-refresh] hosted checkout update failed:', error instanceof Error ? error.message : String(error))
    })
  }
  return updated
}

export function verifyPaycrestWebhook(rawBody: Buffer, signature: unknown) {
  const sig = String(signature ?? '').trim().toLowerCase()
  const secret = paycrestWebhookSecret()
  if (!sig || !secret) return false
  const computed = createHmac('sha256', secret.trim()).update(rawBody).digest('hex').toLowerCase()
  if (computed.length !== sig.length) return false
  try {
    return timingSafeEqual(Buffer.from(computed, 'utf8'), Buffer.from(sig, 'utf8'))
  } catch {
    return false
  }
}

export async function paycrestWebhookHandler(req: Request, res: Response) {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body ?? {}), 'utf8')
  if (!verifyPaycrestWebhook(rawBody, req.headers['x-paycrest-signature'])) {
    return res.status(401).json({ ok: false, error: 'Invalid Paycrest signature' })
  }

  const payload = JSON.parse(rawBody.toString('utf8')) as any
  const data = payload?.data ?? {}
  const orderId = firstText(data.id, data.orderId, data.order_id)
  if (!orderId) return res.json({ ok: true })
  if(typeof data.reference==='string'&&/^pcng-[a-f0-9]{32}$/.test(data.reference)){
    try{
      const {resumeNairaWebhook}=await import('./pocket/naira-orders.js')
      await resumeNairaWebhook(data.reference,orderId)
      return res.json({ok:true})
    }catch{return res.status(503).json({ok:false})}
  }

  const store = await readStore()
  const record = store.orders[orderId]
  if (!record) return res.json({ ok: true })

  const updated = {
    ...record,
    ...paycrestComplianceFields(data, payload.event),
    status: firstText(data.status, record.status),
    ...paycrestTransactionReferences(record,data),
    raw: payload,
    updated_at: new Date().toISOString(),
  }
  Object.assign(updated, await persistPaycrestOrder(updated))
  await syncPosSettlementExecutionByResource(updated)
  let receipt: unknown
  if (updated.source !== 'hosted-checkout' && /^0x[a-fA-F0-9]{64}$/.test(updated.tx_hash || '')) {
    const { reconcilePaycrestOrderPayment } = await import('./paycrest-reconcile.js')
    receipt = (await reconcilePaycrestOrderPayment(updated.intent_id).catch(() => null))?.receipt
  }
  if (updated.source === 'hosted-checkout') {
    const { markHostedCheckoutNairaPayout } = await import('./hosted-checkouts.js')
    await markHostedCheckoutNairaPayout({ intentId: updated.intent_id, status: updated.status }).catch(error => {
      console.error('[paycrest-webhook] hosted checkout update failed:', error instanceof Error ? error.message : String(error))
    })
  }
  return res.json({ ok: true, receipt })
}

/** Marketplace-only order transport. No POS lifecycle.
 * Explicit owner-approved 0.3% commission; strict quote validation binds its amount
 * before reservation/funding. Shared provider-profile defaults are unchanged.
 */
export async function createMarketplacePaycrestOrder(input:{reference:string;amount:string;refundAddress:string;bankCode:string;accountNumber:string;accountName:string}):Promise<unknown>{
 if(!/^[a-zA-Z0-9:_-]{1,90}$/.test(input.reference)||!isAddress(input.refundAddress)||! /^(0|[1-9]\d*)(?:\.\d{1,6})?$/.test(input.amount))throw Error('Invalid Marketplace provider order.')
 // Request the exact 0.3% amount at USDC precision; percentage mode rounds
 // 0.00315 to 0.0032. Never send both mutually exclusive fee parameters.
 return paycrestFetch('/v2/sender/orders',{method:'POST',signal:AbortSignal.timeout(10000),body:JSON.stringify({amount:input.amount,amountIn:'crypto',senderFee:formatUnits(marketplaceBankCommission(parseUnits(input.amount,6)),6),transactionFeePayer:'customer',reference:input.reference,source:{type:'crypto',currency:'USDC',network:'base',refundAddress:input.refundAddress},destination:{type:'fiat',currency:'NGN',recipient:{institution:input.bankCode,accountIdentifier:input.accountNumber,accountName:input.accountName,memo:'Marketplace withdrawal'}}})})
}

// Personal orders are never written to the merchant POS store. Do not log the
// request, provider response or validation details (they may contain KYC).
export async function submitPersonalNairaOrder(payload: ReturnType<typeof import('./pocket/naira-funding.js').personalOrder>) {
  try {
    return await paycrestFetch<unknown>('/v2/sender/orders', {
      method:'POST', body:JSON.stringify(payload), redirect:'error'
    })
  } catch (error) {
    if(error instanceof PaycrestRequestError&&[400,422].includes(error.status))
      throw new PaycrestRequestError('Bank deposit was declined.',422,'NGN_DECLINED')
    throw new Error('Check order by reference before retrying.')
  }
}
