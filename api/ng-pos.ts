import {verifiedQrCheckoutPayer} from './pocket/qr-checkout-payer.js'
import {merchantFeeTotal} from '../src/lib/merchantPaymentFees.js'
import {isPocketBankActivityVisible} from '../src/pocket/lib/pocketBankActivityVisibility.js'
import { baseStablecoin, type BaseStablecoin } from '../src/lib/baseStablecoins.js'
import {usdtPayoutAllowed} from './pocket/usdt-payout-gate.js'
import {requirePocketBasicKyc} from './pocket/kyc-level.js'
import {checkCheckoutBuyerAllowance} from './checkout-buyer-allowance.js'
import {reservePocketBankAllowance} from './pocket/transfer-allowance.js'
import {readPosRetirements,isPosRetired} from './pocket/pos-retirement.js'
import {hasXPayBankFunding} from './pocket/xpay-bank-history.js'
import {legacyXPayTerminal,assertUnifiedXPayDestination,assertUnifiedXPayPaymentRoute,ownsTerminalSetupKey} from './pocket/unified-xpay-store.js'
import type {XPayHistoryEntry} from '../src/pocket/lib/pocketUnifiedXPay.js'
import { mobilePayout, normalizePayoutAccount, pocketFiatCurrency, validPayoutCurrency } from '../src/pocket/lib/pocketFiatCorridors.js'
import { pocketBankStatus } from '../src/pocket/lib/pocketBankStatus.js'
import { resolvePocketPosCheckout } from './pocket/scan-checkout.js'
import type { Request, Response } from 'express'
import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'crypto'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, resolve } from 'path'
import { isAddress } from 'viem'
import { PrivyClient, type User } from '@privy-io/server-auth'
import { readBankQuote, readPocketPaycrestQuote } from './pocket/fx-quote.js'
import { listRegisteredPaymentsForEventIds } from './event-registry.js'
import { hasRenderDurableStore, readDurableJson, writeDurableJson, queryDurablePostgres } from './render-durable-store.js'
import {
  createPaycrestOfframpOrder,
  createPaycrestOnrampOrder,
  getPaycrestPosOrder,
  getPaycrestOnrampRate,
  isPaycrestConfigured,
  isPaycrestAmountUnavailable,
  listPaycrestInstitutions,
  listPaycrestPosOrdersForMerchants,
  listRecipientOrders,
  markPaycrestPosPayment,
  refreshPaycrestOrderStatus,
  resolvePaycrestOfframpAvailability,
  verifyPaycrestAccount,
  getPaycrestOfframpRate,
} from './paycrest-pos.js'
import { reconcilePaycrestOrderPayment, registerPaycrestBankSendReceipt, schedulePaycrestOrderReconciliation } from './paycrest-reconcile.js'
import { verifyEvmUsdcTransfer } from './usdc-transfer-verify.js'
import { recordCirclePocketAction } from './circle-pocket-action-journal.js'
import { preparePosSettlementExecution, syncPosSettlementExecution } from './pocket/pos-payment-executions.js'

const STORE_PATH = process.env.NG_POS_STORE ?? './data/ng-pos-merchants.json'
const NG_POS_STORE_KEY = (process.env.NG_POS_STORE_KEY ?? 'hashpaylink:ng-pos-merchants').trim()
const MAX_TEXT = 90
const IS_RENDER = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL)
const HAS_DURABLE_STORE = hasRenderDurableStore()
const INTERNAL_EVM_RECIPIENT = (process.env.PAYCREST_POS_EVM_ADDRESS ?? process.env.TREASURY_ADDRESS ?? '0xcE5dF9e1115F81a2Fc2F65941B20B820d508e753').trim()

type PayoutPreference = 'INSTANT_FIAT' | 'KEEP_CRYPTO'
type SettlementType = 'INSTANT_FIAT' | 'KEEP_CRYPTO'
type PosNetwork = 'base' | 'arbitrum' | 'arc' | 'solana' | 'ethereum' | 'polygon'
type BankSendNetwork = 'base' | 'polygon'

const POS_NETWORKS: PosNetwork[] = ['base', 'arbitrum', 'arc', 'solana', 'ethereum', 'polygon']
const BANK_SEND_NETWORKS: BankSendNetwork[] = ['base', 'polygon']

type EncryptedBankDetails = {
  ciphertext: string
  iv: string
  tag: string
  keyVersion: string
}

type MerchantProfile = {
  merchant_id: string
  owner_id?: string
  owner_email?: string
  owner_first_name?: string
  owner_last_name?: string
  display_name: string
  country: 'NG' | 'UG' | 'KE' | 'TZ'
  payout_preference: PayoutPreference
  encrypted_bank_details?: EncryptedBankDetails
  bank_name?: string
  bank_code?: string
  bank_last4?: string
  bank_account_name?: string
  circle_smart_wallet_address: string
  solana_wallet_address?: string
  network_wallets?: Partial<Record<PosNetwork,string>>
  supported_networks?: PosNetwork[]
  kyc_status: 'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'RESTRICTED'
  settlement_enabled: boolean
  source?: 'pos' | 'bank-receive' | 'bank-withdraw'
  created_at: string
  updated_at: string
  idempotency_key?: string
  creation_response?: Record<string, unknown>
}

type Store = {
  merchants: Record<string, MerchantProfile>
  intents?: Record<string, OfframpIntent>
  bank_send_links?: Record<string, BankSendLink>
}

type OfframpIntent = {
  source_token?: BaseStablecoin
  xpay_checkout_id?: string
  fiat_currency?: 'NGN' | 'UGX' | 'KES' | 'TZS'
  intent_id: string
  merchant_id: string
  amount_ngn: string
  estimated_amount_usdc: string
  fx_rate_ngn_per_usdc: string
  source?: 'pos' | 'bank-receive' | 'bank-withdraw'
  created_at: string
  expires_at: string
}

type BankSendLink = {
  link_id: string
  owner_id?: string
  owner_email?: string
  owner_first_name?: string
  owner_last_name?: string
  display_name: string
  amount_ngn?: string
  flexible_amount?: boolean
  destination_network: BankSendNetwork
  destination_address: string
  country: 'NG'
  source: 'bank-send'
  created_at: string
  updated_at: string
  idempotency_key?: string
  creation_response?: Record<string, unknown>
}

function cleanText(value: unknown, fallback = '') {
  return String(value ?? fallback).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
}

async function syncOwnedPosExecution(order: Awaited<ReturnType<typeof getPaycrestPosOrder>>) {
  if (!order || order.source !== 'ngpos') return undefined
  const store = await readStore()
  const ownerId = store.merchants[order.merchant_id]?.owner_id
  if (!ownerId) return undefined
  return syncPosSettlementExecution({ ownerId, order })
}

function creationIdempotencyKey(req: Request, body: Record<string, unknown>) {
  const value = String(req.headers['idempotency-key'] ?? body.idempotency_key ?? '').trim()
  return /^[a-zA-Z0-9:_-]{16,128}$/.test(value) ? value : ''
}

function idempotentResourceId(prefix: string, ownerId: string, idempotencyKey: string, length = 16) {
  const digest = createHash('sha256').update(`${prefix}:${ownerId}:${idempotencyKey}`).digest('base64url')
  return `${prefix}_${digest.slice(0, length)}`
}

function shortAddress(value: string) {
  const text = String(value || '').trim()
  return text.length > 12 ? `${text.slice(0, 6)}...${text.slice(-4)}` : text
}

function getBearerToken(req: Request) {
  const auth = req.headers.authorization ?? ''
  return auth.match(/^Bearer\s+(.+)$/i)?.[1]
}

function isPolydeskServiceRequest(req: Request) {
  const expected = process.env.HASH_PAYLINK_POLYDESK_SERVICE_TOKEN?.trim()
  const supplied = getBearerToken(req)?.trim()
  return Boolean(expected && supplied && supplied === expected)
}

function linkedEmail(user: User) {
  for (const account of user.linkedAccounts ?? []) {
    if (account.type === 'email' && 'address' in account && typeof account.address === 'string') {
      return account.address.toLowerCase()
    }
  }
  return ''
}

async function verifiedPrivyUser(req: Request) {
  const privyAppId = process.env.PRIVY_APP_ID ?? process.env.VITE_PRIVY_APP_ID
  const privyAppSecret = process.env.PRIVY_APP_SECRET
  if (!privyAppId || !privyAppSecret) {
    const error = new Error('Privy server auth is not configured.')
    ;(error as Error & { status?: number }).status = 503
    throw error
  }
  const token = getBearerToken(req)
  if (!token) {
    const error = new Error('Missing Privy access token.')
    ;(error as Error & { status?: number }).status = 401
    throw error
  }
  const client = new PrivyClient(privyAppId, privyAppSecret)
  const claims = await client.verifyAuthToken(token)
  const user = await client.getUserById(claims.userId)
  return { userId: claims.userId, email: linkedEmail(user) }
}

async function verifiedPrivyUserId(req: Request) {
  const session = await verifiedPrivyUser(req)
  return session.userId
}

function cleanAmount(value: unknown) {
  const raw = String(value ?? '').replace(/,/g, '').trim()
  if (!/^\d+(?:\.\d{1,6})?$/.test(raw)) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function cleanOrigin(value: unknown) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    return url.origin.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

function normalizePosNetworks(value: unknown): PosNetwork[] {
  const raw = Array.isArray(value) ? value : [value]
  const selected = raw
    .map((item) => String(item ?? '').toLowerCase())
    .filter((item): item is PosNetwork => POS_NETWORKS.includes(item as PosNetwork))
  const deduped = Array.from(new Set(selected))
  return deduped.length ? deduped : ['base']
}

function isEvmPosNetwork(network: PosNetwork) {
  return network !== 'solana'
}

function isSolanaAddress(value: string) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
}

function merchantNetworks(merchant: MerchantProfile): PosNetwork[] {
  return normalizePosNetworks(merchant.supported_networks)
}

function requestedNetwork(value: unknown, merchant: MerchantProfile): PosNetwork {
  const supported = merchantNetworks(merchant)
  const raw = String(value ?? supported[0] ?? 'base').toLowerCase() as PosNetwork
  return supported.includes(raw) ? raw : supported[0] ?? 'base'
}

function paymentSurfaceOrigin(origin: string) {
  try {
    return new URL(origin).hostname.toLowerCase() === 'pocket.hashpaylink.com'
      ? 'https://app.hashpaylink.com'
      : origin
  } catch {
    return origin
  }
}

function originFromRequest(req: Request, explicitOrigin?: unknown) {
  const browserOrigin = cleanOrigin(explicitOrigin) || cleanOrigin(req.headers.origin)
  if (browserOrigin) return paymentSurfaceOrigin(browserOrigin)

  const refererOrigin = cleanOrigin(req.headers.referer)
  if (refererOrigin) return paymentSurfaceOrigin(refererOrigin)

  const configured = process.env.PUBLIC_PAYLINK_ORIGIN ?? process.env.HASH_PAYLINK_BASE_URL
  const configuredOrigin = cleanOrigin(configured)
  if (configuredOrigin) return configuredOrigin

  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'https').split(',')[0].trim()
  const host = req.headers['x-forwarded-host'] ?? req.headers.host
  return paymentSurfaceOrigin(`${proto}://${host}`)
}

async function readStore(direct?: {intentId:string; ownerId:string}): Promise<Store> {
  if (direct && HAS_DURABLE_STORE) {
    const {bankDraftByIntent} = await import('./pocket/bank-review-storage.js')
    const {rows} = await queryDurablePostgres<{intent:OfframpIntent;merchant:MerchantProfile}>(
      bankDraftByIntent, [NG_POS_STORE_KEY,direct.intentId,direct.ownerId])
    const draft = rows[0]
    if (!draft || draft.intent.merchant_id !== draft.merchant.merchant_id) {
      throw ngPosRequestError(409,'Could not verify this transfer. Try again.')
    }
    return {intents:{[direct.intentId]:draft.intent},merchants:{[draft.merchant.merchant_id]:draft.merchant}}
  }
  try {
    const remote = await readDurableJson<Partial<Store>>(NG_POS_STORE_KEY)
    if (remote) {
      return { merchants: remote.merchants ?? {}, intents: remote.intents ?? {}, bank_send_links: remote.bank_send_links ?? {} }
    }
  } catch (error) {
    console.warn('[ng-pos] durable load failed; using file fallback.', error instanceof Error ? error.message : String(error))
  }

  try {
    const raw = await readFile(resolve(STORE_PATH), 'utf8')
    const parsed = JSON.parse(raw) as Partial<Store>
    return { merchants: parsed.merchants ?? {}, intents: parsed.intents ?? {}, bank_send_links: parsed.bank_send_links ?? {} }
  } catch {
    return { merchants: {}, intents: {}, bank_send_links: {} }
  }
}

async function writeStore(store: Store) {
  const normalized = { merchants: store.merchants ?? {}, intents: store.intents ?? {}, bank_send_links: store.bank_send_links ?? {} }
  const path = resolve(STORE_PATH)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')

  if (IS_RENDER && !HAS_DURABLE_STORE) {
    throw new Error('Durable XPay storage is not configured. Add DATABASE_URL on Render before creating XPay QR links.')
  }

  try {
    await writeDurableJson(NG_POS_STORE_KEY, normalized)
  } catch (error) {
    if (IS_RENDER) {
      throw new Error('Durable XPay storage failed. Check DATABASE_URL on Render before creating XPay QR links.')
    }
    console.warn('[ng-pos] durable save failed; file fallback was saved.', error instanceof Error ? error.message : String(error))
  }
}

async function publicMerchant(merchant: MerchantProfile) {
  const fiatCurrency = pocketFiatCurrency(merchant.country)
  const { rate, source } = await getPosFiatRate(fiatCurrency)
  return {
    merchant_id: merchant.merchant_id,
    display_name: merchant.display_name,
    country: merchant.country,
    fiat_currency: fiatCurrency,
    payout_preference: merchant.payout_preference,
    settlement_enabled: merchant.settlement_enabled,
    kyc_status: merchant.kyc_status,
    circle_smart_wallet_address: merchant.circle_smart_wallet_address,
    solana_wallet_address: merchant.solana_wallet_address,
    supported_networks: merchantNetworks(merchant),
    network_wallets: merchant.network_wallets,
    bank_configured: Boolean(merchant.encrypted_bank_details),
    bank_name: merchant.bank_name,
    bank_last4: merchant.bank_last4,
    bank_account_name: merchant.bank_account_name,
    fx_rate_ngn_per_usdc: rate.toFixed(2),
    fx_source: source,
  }
}

async function getNgnRate() {
  const quote = await readPocketPaycrestQuote('0.5')
  return {
    rate: quote.rate,
    source: quote.source,
    cachedAt: quote.quotedAt,
    stale: Boolean(quote.stale),
  }
}

async function getPosFiatRate(currency: 'NGN' | 'UGX' | 'KES' | 'TZS') {
  if (currency === 'NGN') return getNgnRate()
  return { rate: await getPaycrestOfframpRate({ network: 'base', token: 'USDC', fiat: currency }), source: 'paycrest' }
}

async function resolveNgnPayoutQuote(amount: number, amountCurrency: 'NGN' | 'UGX' | 'KES' | 'TZS' | 'USDC', fiatCurrency: 'NGN' | 'UGX' | 'KES' | 'TZS' = 'NGN') {
  let amountUsdc = amountCurrency === 'USDC' ? amount : amount / (await getPosFiatRate(fiatCurrency)).rate
  let rate = 0
  for (let attempt = 0; attempt < (amountCurrency === fiatCurrency ? 2 : 1); attempt += 1) {
    const requested = amountUsdc.toFixed(6).replace(/\.?0+$/, '')
    let availability: Awaited<ReturnType<typeof resolvePaycrestOfframpAvailability>>
    try {
      availability = await resolvePaycrestOfframpAvailability({ amount: requested, network: 'base', token: 'USDC', fiat: fiatCurrency })
    } catch (reason) {
      if (isPaycrestAmountUnavailable(reason)) throw ngPosRequestError(503, 'Bank payout is unavailable for this amount. Try a different amount. Your money has not moved.')
      throw reason
    }
    if (!availability.exact) {
      const availableNgn = Math.floor(Number(availability.availableUsdc) * availability.rate * 100) / 100
      throw ngPosRequestError(409, `Up to ${fiatCurrency} ${availableNgn.toLocaleString('en-NG', { maximumFractionDigits: 2 })} is available now. Enter this amount or less.`)
    }
    rate = availability.rate
    amountUsdc = amountCurrency === 'USDC' ? amount : amount / rate
  }
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(amountUsdc) || amountUsdc <= 0) {
    throw ngPosRequestError(503, 'Bank payout is temporarily unavailable. Your money has not moved.')
  }
  return {
    rate,
    source: 'paycrest',
    amountNgn: amountCurrency === fiatCurrency ? amount : amount * rate,
    amountUsdc,
  }
}

function getBankEncryptionKey() {
  const raw = process.env.NG_POS_BANK_ENCRYPTION_KEY ?? ''
  if (!raw) return null
  return createHash('sha256').update(raw).digest()
}

function encryptBankDetails(input: {
  bank_code: string
  account_number: string
  account_name: string
}) {
  const key = getBankEncryptionKey()
  if (!key) throw new Error('NG_POS_BANK_ENCRYPTION_KEY is required before storing bank details.')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const payload = JSON.stringify(input)
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    keyVersion: process.env.NG_POS_BANK_KEY_VERSION ?? 'local-v1',
  }
}

function decryptBankDetails(details: EncryptedBankDetails) {
  const key = getBankEncryptionKey()
  if (!key) throw new Error('NG_POS_BANK_ENCRYPTION_KEY is required before reading bank details.')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(details.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(details.tag, 'base64'))
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(details.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8')
  return JSON.parse(decrypted) as { bank_code: string; account_number: string; account_name: string }
}

function normalizeBankLookup(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function looksLikePaycrestInstitutionCode(value: string) {
  return /^[A-Z0-9]{8}$/.test(value.trim())
}

async function resolvePaycrestInstitutionCode(input: { bankCode?: string; bankName?: string; currency?: string }, directory?: Awaited<ReturnType<typeof listPaycrestInstitutions>>) {
  const rawCode = cleanText(input.bankCode, '').trim()
  const rawName = cleanText(input.bankName, '').trim()
  if (looksLikePaycrestInstitutionCode(rawCode)) return rawCode.toUpperCase()

  const lookup = normalizeBankLookup(rawName || rawCode)
  if (!lookup) return rawCode

  const institutions = directory ?? await listPaycrestInstitutions(input.currency ?? 'NGN')
  const exact = institutions.find(institution =>
    normalizeBankLookup(institution.code) === lookup ||
    normalizeBankLookup(institution.name) === lookup
  )
  if (exact) return exact.code

  const fuzzy = institutions.find(institution => {
    const name = normalizeBankLookup(institution.name)
    return name.includes(lookup) || lookup.includes(name)
  })
  return fuzzy?.code ?? rawCode
}

function buildPayUrl(req: Request, merchant: MerchantProfile, network: PosNetwork, amountUsdc: string, amountNgn: string, settlementType: SettlementType, explicitOrigin?: unknown, intentId?: string, source: 'pos' | 'bank-receive' = 'pos') {
  const params = new URLSearchParams()
  if (amountUsdc) params.set('a', amountUsdc)
  else params.set('f', '1')
  params.set('n', network)
  if (settlementType === 'INSTANT_FIAT') {
    // Paycrest supplies the receive address during checkout preparation.
  } else if (network === 'solana') {
    params.set('s', merchant.solana_wallet_address ?? '')
  } else {
    const recipient=merchant.network_wallets?merchant.network_wallets[network]:merchant.circle_smart_wallet_address
    if(!recipient||!isAddress(recipient))throw ngPosRequestError(409,'Merchant wallet is unavailable on this network.')
    params.set('e', recipient)
  }
  params.set('m', merchant.display_name)
  params.set('fiat_currency', pocketFiatCurrency(merchant.country))
  params.set('src', source === 'bank-receive' ? 'bank-receive' : 'ngpos')
  params.set('merchant', merchant.merchant_id)
  params.set('settlement', settlementType.toLowerCase())
  if (amountNgn) params.set('ngn', amountNgn) // Legacy amount parameter; fiat_currency supplies its unit.
  if (settlementType === 'INSTANT_FIAT') {
    params.set('offramp', 'paycrest')
    if (!amountUsdc) {
      params.set('fx', pocketFiatCurrency(merchant.country))
      params.set('fs', '1')
    }
    if (intentId) params.set('intent', intentId)
    if (merchant.bank_name) params.set('bank', merchant.bank_name)
    if (merchant.bank_last4) params.set('acct', `****${merchant.bank_last4}`)
    if (merchant.bank_account_name) params.set('acctName', merchant.bank_account_name)
  }
  return `${originFromRequest(req, explicitOrigin)}/pay?${params.toString()}`
}

function buildDashboardUrl(req: Request, merchant: MerchantProfile, explicitOrigin?: unknown) {
  const params = new URLSearchParams()
  params.set('src', 'ngpos')
  if (merchant.source !== 'bank-receive') {
    params.set('id', `ngpos-${merchant.merchant_id}`)
  }
  return `${originFromRequest(req, explicitOrigin)}/dashboard?${params.toString()}`
}

function parseBankSendNetwork(value: unknown): BankSendNetwork {
  const normalized = String(value ?? '').trim().toLowerCase()
  return BANK_SEND_NETWORKS.includes(normalized as BankSendNetwork) ? normalized as BankSendNetwork : 'base'
}

function buildBankSendPayUrl(req: Request, link: BankSendLink, explicitOrigin?: unknown) {
  const params = new URLSearchParams()
  params.set('src', 'bank-send')
  params.set('onramp', 'paycrest')
  params.set('bankSend', link.link_id)
  params.set('n', 'base')
  params.set('destNet', link.destination_network)
  params.set('e', link.destination_address)
  params.set('m', link.display_name)
  if (link.amount_ngn) params.set('ngn', link.amount_ngn)
  else params.set('f', '1')
  return `${originFromRequest(req, explicitOrigin)}/pay?${params.toString()}`
}

function parseSettlementType(value: unknown): SettlementType {
  return value === 'INSTANT_FIAT' ? 'INSTANT_FIAT' : 'KEEP_CRYPTO'
}

function isVisiblePaycrestHistoryStatus(status: string) {
  const normalized = status.trim().toLowerCase()
  return ['deposited', 'pending', 'fulfilling', 'fulfilled', 'validated', 'settling', 'settled', 'refunding', 'refunded', 'failed', 'rejected', 'expired', 'cancelled', 'canceled', 'reverted'].includes(normalized)
}

function isReconcileablePaycrestStatus(status: string) {
  const normalized = status.trim().toLowerCase()
  return ['deposited', 'pending', 'validated', 'settling', 'refunding'].includes(normalized)
}

function isSettledPaycrestStatus(status: string) {
  const normalized = status.trim().toLowerCase()
  return normalized === 'settled' || normalized === 'validated'
}

export function paycrestActivityHashes(order: { tx_hash?: string; intent_id: string; paycrest_order_id: string; raw?: unknown }) {
  const raw = order.raw as { transactionLogs?: Array<{ tx_hash?: string; txHash?: string }> } | undefined
  return [...new Set([order.tx_hash, `paycrest_${order.intent_id}`, `paycrest_${order.paycrest_order_id}`,
    ...(raw?.transactionLogs || []).map(log => log.tx_hash || log.txHash)].filter((hash): hash is string => Boolean(hash)))]
}
export function paycrestActivityFundingHash(order: { tx_hash?: string; source?: string; intent_id: string; raw?: unknown }) {
  const raw = order.raw as { transactionLogs?: Array<{ status?: string; tx_hash?: string; txHash?: string }> } | undefined
  const deposit = raw?.transactionLogs?.find(log => log.status === 'crypto_deposited')
  return (order.source !== 'bank-send' && (deposit?.tx_hash || deposit?.txHash)) || order.tx_hash || `paycrest_${order.intent_id}`
}
export function mergeRegisteredPaycrestActivity<
  T extends { eventId: string; txHash: string; ts: number; chain?: string },
  P extends { eventId: string; txHash: string; ts: number; chain?: string; relatedTxHashes?: string[]; providerReference?: string },
>(payments: T[], paycrestRows: P[]) {
  const key = (row: { eventId:string; chain?:string }, hash:string) => `${row.eventId}:${row.chain || ''}:${hash.toLowerCase()}`
  const byHash = new Map<string,P>()
  for (const row of paycrestRows) for (const hash of [row.txHash,...(row.relatedTxHashes || [])]) if(hash) byHash.set(key(row,hash),row)
  const merged = payments.map(payment => {
    const provider = byHash.get(key(payment,payment.txHash))
    return provider ? { ...payment, ...provider, eventId:payment.eventId, txHash:payment.txHash, ts:payment.ts } : payment
  })
  // Funding and settlement receipts remain in the registry; Activity shows one order.
  return merged.filter((row,index) => {
    const provider = byHash.get(key(row,row.txHash))
    if(!provider?.providerReference)return true
    const siblings=merged.map((item,i)=>({item,i})).filter(({item})=>byHash.get(key(item,item.txHash))===provider)
    const canonical=siblings.find(({item})=>item.txHash.toLowerCase()===provider.txHash.toLowerCase()) || siblings[0]
    return canonical.i===index
  })
}

const historyRefreshAfter = new Map<string,number>()
async function refreshPendingHistoryOrders<T extends { intent_id:string; source?:string; status:string; updated_at:string }>(orders:T[]) {
  const now=Date.now()
  const candidates=orders.filter(order=>order.source?.startsWith('bank-')
    && ['pending','deposited','fulfilling','fulfilled','validated','settling','refunding'].includes(order.status.toLowerCase())
    && now-Date.parse(order.updated_at)>60_000 && (historyRefreshAfter.get(order.intent_id)||0)<=now).slice(0,3)
  for(const order of candidates){if(historyRefreshAfter.size>=512)historyRefreshAfter.delete(historyRefreshAfter.keys().next().value!);historyRefreshAfter.set(order.intent_id,now+60_000)}
  let timer:ReturnType<typeof setTimeout>|undefined
  const work=Promise.all(candidates.map(order=>refreshPaycrestOrderStatus(order.intent_id).catch(()=>null)))
  const refreshed=await Promise.race([work,new Promise<[]>(resolve=>{timer=setTimeout(()=>resolve([]),2000)})]).finally(()=>clearTimeout(timer))
  return orders.map(order=>refreshed.find(next=>next?.intent_id===order.intent_id) || order)
}

export function bankWithdrawActivityStatus(order: { status: string; tx_hash?: string }) {
  return pocketBankStatus(order.status, 'bank-withdraw', /^0x[a-f0-9]{64}$/i.test(order.tx_hash || ''))
}

export function paycrestActivityTimestamp(order: { created_at?: string; updated_at?: string }) {
  const createdAt = Date.parse(order.created_at || '')
  if (Number.isFinite(createdAt)) return createdAt
  const updatedAt = Date.parse(order.updated_at || '')
  return Number.isFinite(updatedAt) ? updatedAt : 0
}

export async function listNgPosResourcesForOwner(privyUserId: string) {
  const [store,retired] = await Promise.all([readStore(),readPosRetirements()])
  return Object.values(store.merchants ?? {}).filter(merchant => merchant.owner_id === privyUserId).map(merchant => ({
    merchant_id: merchant.merchant_id, display_name: merchant.display_name, deleted_at:retired[merchant.merchant_id]?.deletedAt,
    source: merchant.source, bank_name: merchant.bank_name, bank_last4: merchant.bank_last4, created_at: merchant.created_at,
  }))
}

// Only bank collection resources owned by this account; no payout or terminal mixing.
export async function listPocketBankCollections(owner: string) {
 const [store,retired] = await Promise.all([readStore(),readPosRetirements()])
 return Object.values(store.merchants || {}).filter(m=>m.owner_id===owner&&m.source==='bank-receive').flatMap(m=>{
  const link = (m.creation_response as any)?.link
  if (!link?.payment_url) return []
  const url = new URL(link.payment_url)
  // Every contributor receives a new quote and payout intent.
  url.searchParams.delete('intent')
  return [{eventId:m.merchant_id,title:m.display_name,paymentUrl:url.toString(),kind:'bank' as const,createdAt:Date.parse(m.created_at),updatedAt:Date.parse(m.updated_at),deletedAt:retired[m.merchant_id]?.deletedAt ? Date.parse(retired[m.merchant_id].deletedAt) : undefined}]
 })
}

export async function ownsPocketPosQr(owner:string,id:string){
 const merchant=(await readStore()).merchants[id]
 return !!merchant&&merchant.owner_id===owner&&(!merchant.source||merchant.source==='pos')
}

// Authorization must read ownership only, never refresh or repair payment history.
export async function ownsNgPosMerchant(ownerId: string, merchantId: string) {
  if (!ownerId || !merchantId) return false
  const store = await readStore()
  return store.merchants[merchantId]?.owner_id === ownerId
}

export async function listNgPosHistoryForOwner(privyUserId: string, options: { repair?: boolean } = {}) {
  const store = await readStore()
  const merchants = Object.values(store.merchants ?? {})
    .filter(merchant => merchant.owner_id === privyUserId)
  const bankSendLinks = Object.values(store.bank_send_links ?? {})
    .filter(link => link.owner_id === privyUserId)
  const merchantIds = merchants.map(merchant => merchant.merchant_id)
  const bankSendLinkIds = bankSendLinks.map(link => link.link_id)
  const bankSendById = new Map(bankSendLinks.map(link => [link.link_id, link]))
  const merchantById = new Map(merchants.map(merchant => [merchant.merchant_id, merchant]))
  const storedOrders = await listPaycrestPosOrdersForMerchants([...merchantIds, ...bankSendLinkIds])
  const paycrestOrders = options.repair === false ? storedOrders : await refreshPendingHistoryOrders(storedOrders)
  for (const order of options.repair === false ? [] : paycrestOrders) {
    if (order.source !== 'bank-send' && order.tx_hash && /^0x[a-fA-F0-9]{64}$/.test(order.tx_hash)) {
      // Repair a receipt synchronously when payment was persisted but a browser,
      // worker, deploy, or provider callback stopped before event registration.
      await reconcilePaycrestOrderPayment(order.intent_id).catch(() => null)
    } else if (order.source !== 'bank-send' && isReconcileablePaycrestStatus(order.status)) {
      schedulePaycrestOrderReconciliation(order.intent_id)
    } else if (order.source === 'bank-send' && isSettledPaycrestStatus(order.status)) {
      await registerPaycrestBankSendReceipt(order).catch(() => null)
    }
  }
  const payments = await listRegisteredPaymentsForEventIds([
    ...merchants.map(merchant => `ngpos-${merchant.merchant_id}`),
    ...bankSendLinkIds.map(linkId => `bank-send-${linkId}`),
  ])
  const existingTxHashes = new Set(payments.map(payment => payment.txHash.toLowerCase()).filter(Boolean))
  const allPaycrestRows = paycrestOrders
    .filter(order => isVisiblePaycrestHistoryStatus(order.status))
    .filter(order => {
      const bankWithdraw = order.source === 'bank-withdraw' || merchantById.get(order.merchant_id)?.source === 'bank-withdraw'
      return isPocketBankActivityVisible({source:bankWithdraw?'bank-withdraw':order.source,txHash:order.tx_hash})
    })
    .map(order => {
      const isBankSendOrder = order.source === 'bank-send'
      const link = isBankSendOrder ? bankSendById.get(order.merchant_id) : undefined
      const merchant = merchantById.get(order.merchant_id)
      const isBankWithdrawOrder = !isBankSendOrder && (order.source === 'bank-withdraw' || merchant?.source === 'bank-withdraw')
      const isBankReceiveOrder = !isBankSendOrder && (order.source === 'bank-receive' || merchant?.source === 'bank-receive')
      return {
        eventId: isBankSendOrder ? `bank-send-${order.merchant_id}` : `ngpos-${order.merchant_id}`,
        txHash: paycrestActivityFundingHash(order),
        relatedTxHashes: paycrestActivityHashes(order),
        chain: isBankSendOrder ? (order.destination_network || link?.destination_network || 'base') : 'base',
        payer: isBankSendOrder
          ? (order.payer_name || order.payer_email || 'Bank transfer payer')
          : (order.payer_wallet || order.payer_email || 'Circle wallet payer'),
        memo: isBankSendOrder
          ? (link?.display_name || 'Bank send funding')
          : isBankWithdrawOrder
            ? 'Direct bank payout'
          : isBankReceiveOrder
            ? 'Bank receive payment'
            : 'XPay payment',
        amount: order.merchant_fees?.netAmount || order.amount_usdc,
        ...(order.merchant_fees?{merchantFees:order.merchant_fees,merchantNetAmount:order.merchant_fees.netAmount,feeAmount:merchantFeeTotal(order.merchant_fees,6),feeAsset:baseStablecoin(order.source_token)}:{}),
        assetSymbol: baseStablecoin(order.source_token),
        // Provider status refreshes must not move an older payment to the top.
        // A registered receipt keeps its confirmation time in mergeRegisteredPaycrestActivity.
        ts: paycrestActivityTimestamp(order),
        statusUpdatedAt: Date.parse(order.updated_at || order.created_at) || paycrestActivityTimestamp(order),
        providerReference: order.intent_id,
        bankOrderId: order.paycrest_order_id,
        source: isBankSendOrder ? 'bank-send' : isBankWithdrawOrder ? 'bank-withdraw' : isBankReceiveOrder ? 'bank-receive' : 'ngpos',
        merchantId: order.merchant_id,
        contextLabel: isBankSendOrder
          ? `${order.destination_network || link?.destination_network || 'base'} USDC ${shortAddress(order.destination_address || link?.destination_address || '')}`.trim()
          : order.bank_name
            ? `${order.bank_name} ****${order.bank_last4 || ''}`.trim()
            : isBankWithdrawOrder ? 'Direct bank payout' : isBankReceiveOrder ? 'Bank receive' : 'XPay',
        settlementType: isBankSendOrder ? 'PAYCREST_ONRAMP' : 'INSTANT_FIAT',
        amountNgn: order.merchant_net_fiat || order.provider_amount_to_transfer || order.amount_ngn,
        fiatCurrency: order.fiat_currency || 'NGN',
        handoffVerified: isBankWithdrawOrder && /^0x[a-f0-9]{64}$/i.test(order.tx_hash || ''),
        bankSettlementStatus: isBankWithdrawOrder ? order.status : undefined,
        paycrestStatus: isBankWithdrawOrder ? bankWithdrawActivityStatus(order) : order.status,
        direction: isBankWithdrawOrder ? 'out' : 'in',
        recipient: isBankSendOrder
          ? (order.destination_address || link?.destination_address || '')
          : (order.bank_account_name || merchant?.display_name || ''),
        destination: isBankSendOrder
          ? `${order.destination_network || link?.destination_network || 'base'} USDC wallet`
          : order.bank_name
            ? `${order.bank_name} ****${order.bank_last4 || ''}`.trim()
            : isBankReceiveOrder ? 'Bank receive' : 'XPay',
        bankName: isBankSendOrder ? order.provider_institution : order.bank_name,
        bankLast4: isBankSendOrder ? (order.provider_account_identifier || '').slice(-4) : order.bank_last4,
        accountName: order.bank_account_name,
        ...(!isBankSendOrder&&!isBankWithdrawOrder&&!isBankReceiveOrder&&merchant?.display_name?{activityLabel:merchant.display_name}:{}),
      }
    })
  const enrichedPayments = mergeRegisteredPaycrestActivity(payments.map(p=>p.merchantFees?{...p,amount:p.merchantFees.netAmount,feeAmount:merchantFeeTotal(p.merchantFees,6),direction:'in'}:p), allPaycrestRows)
  const matchedOrders = new Set(enrichedPayments.map(row => 'providerReference' in row ? row.providerReference : undefined).filter(Boolean))
  const paycrestRows = allPaycrestRows
    .filter(row => !matchedOrders.has(row.providerReference) && (!row.txHash || !existingTxHashes.has(row.txHash.toLowerCase())))
  return {
    merchants: merchants.map(merchant => ({
      merchant_id: merchant.merchant_id,
      display_name: merchant.display_name,
      source: merchant.source,
      bank_name: merchant.bank_name,
      bank_last4: merchant.bank_last4,
      created_at: merchant.created_at,
    })),
    bankSendLinks: bankSendLinks.map(link => ({
      link_id: link.link_id,
      display_name: link.display_name,
      destination_network: link.destination_network,
      destination_address: link.destination_address,
      amount_ngn: link.amount_ngn,
      flexible_amount: link.flexible_amount,
      created_at: link.created_at,
    })),
    payments: [...enrichedPayments, ...paycrestRows].sort((a, b) => Number((b.ts || 0) - (a.ts || 0))),
  }
}

function ngPosRequestError(status: number, message: string) {
  return Object.assign(new Error(message), { status })
}

export async function listNgPosInstitutions(currency: unknown = 'NGN') {
  if (!isPaycrestConfigured()) {
    throw ngPosRequestError(400, 'Paycrest is not configured. Add PAYCREST_API_KEY before loading banks.')
  }
  const normalizedCurrency = cleanText(currency, 'NGN').toUpperCase()
  const institutions = await listPaycrestInstitutions(normalizedCurrency)
  return supportedInstitutions(normalizedCurrency, institutions)
}

function supportedInstitutions(normalizedCurrency: string, institutions: Awaited<ReturnType<typeof listPaycrestInstitutions>>) {
  if (normalizedCurrency !== 'KES' && normalizedCurrency !== 'TZS') return institutions
  return institutions.filter(row => row.type === 'bank' ||
    (row.type === 'mobile_money' && mobilePayout(normalizedCurrency, row.code)))
}

export async function verifyNgPosBankAccount(body: Record<string, unknown>) {
  const currency = body.currency ?? 'NGN'
  if (!validPayoutCurrency(currency)) throw ngPosRequestError(400, 'Unsupported payout currency.')
  const bankCode = cleanText(body.bank_code, '')
  const bankName = cleanText(body.bank_name, '')
  const accountNumber = normalizePayoutAccount(body.account_number, currency, body.bank_code)
  if (!bankCode || !accountNumber) {
    throw ngPosRequestError(400, currency === 'KES' || currency === 'TZS' ? 'Check the account or mobile money number and provider.' : currency === 'UGX' ? 'Enter a valid Uganda mobile money number and provider.' : 'Enter a valid bank and 10-digit account number.')
  }
  if (!isPaycrestConfigured()) {
    throw ngPosRequestError(400, 'Paycrest is not configured. Add PAYCREST_API_KEY before verifying bank accounts.')
  }
  // Resolve aliases and validate the route against one fresh directory per request.
  const directory = currency === 'KES' || currency === 'TZS' ? await listPaycrestInstitutions(currency) : undefined
  const resolvedBankCode = await resolvePaycrestInstitutionCode({ bankCode, bankName, currency }, directory)
  if (directory) {
    const banks = supportedInstitutions(currency, directory)
    if (!banks.some(bank => bank.code === resolvedBankCode)) throw ngPosRequestError(400, 'Select a bank or mobile money provider for this country.')
  }
  if (currency === 'UGX' && !['MOMOUGPC', 'AIRTUGPC'].includes(resolvedBankCode)) throw ngPosRequestError(400, 'Select a supported Uganda mobile money provider.')
  if (currency === 'NGN' && ['MOMOUGPC', 'AIRTUGPC'].includes(resolvedBankCode)) throw ngPosRequestError(400, 'Select the matching payout country.')
  const accountName = await verifyPaycrestAccount({ institution: resolvedBankCode, accountIdentifier: accountNumber, currency })
  if (accountName === 'OK' && mobilePayout(currency, resolvedBankCode)) {
    return { account_name: '', bank_code: resolvedBankCode, name_required: true as const }
  }
  if (!accountName || accountName === 'OK') {
    throw ngPosRequestError(503, 'The provider could not return the account holder name. Ownership cannot be verified yet. Try again later.')
  }
  return { account_name: accountName, bank_code: resolvedBankCode }
}

export async function createNgPosMerchant(req: Request, body: Record<string, unknown> = req.body ?? {}, verifiedNetworkWallets?: Partial<Record<PosNetwork,string>>) {
  if (body.country !== undefined && body.country !== 'NG' && body.country !== 'UG') throw ngPosRequestError(400, 'Unsupported payout country.')
  const country = body.country === 'UG' ? 'UG' : 'NG'
  const currency = pocketFiatCurrency(country)
  const preference = body.payout_preference === 'INSTANT_FIAT' ? 'INSTANT_FIAT' : 'KEEP_CRYPTO'
  const session = await verifiedPrivyUser(req)
  const ownerId = session.userId
  if(preference==='INSTANT_FIAT')await requirePocketBasicKyc(ownerId)
  const idempotencyKey = creationIdempotencyKey(req, body)
  if (!idempotencyKey) throw ngPosRequestError(400, 'Missing or invalid idempotency key.')
  const store = await readStore()
  const existingMerchant = Object.values(store.merchants).find(merchant => (
    merchant.owner_id === ownerId && merchant.idempotency_key === idempotencyKey
  ))
  if (existingMerchant) {
    const replay = existingMerchant.creation_response ?? { ok: true, merchant: await publicMerchant(existingMerchant) }
    return { ...replay, replayed: true }
  }
  if(preference==='INSTANT_FIAT'?!await ownsTerminalSetupKey(ownerId,idempotencyKey,'bank'):!verifiedNetworkWallets||!await ownsTerminalSetupKey(ownerId,idempotencyKey,'stablecoins'))throw ngPosRequestError(409,'Set up receiving accounts inside XPay.')
  let ownerEmail = cleanText(body.owner_email, '').toLowerCase()
  if (session.email && ownerEmail && session.email !== ownerEmail) {
    throw ngPosRequestError(403, 'Signed-in email does not match this payout profile.')
  }
  ownerEmail = session.email || ownerEmail
  const ownerFirstName = cleanText(body.owner_first_name, '')
  const ownerLastName = cleanText(body.owner_last_name, '')
  const displayName = cleanText(body.display_name, 'Local merchant')
  const requestedWallet = cleanText(body.circle_smart_wallet_address, '') as `0x${string}`
  const solanaWallet = cleanText(body.solana_wallet_address, '')
  const supportedNetworks = normalizePosNetworks(body.supported_networks)
  const needsEvmWallet = supportedNetworks.some(isEvmPosNetwork)
  const needsSolanaWallet = supportedNetworks.includes('solana')
  const wallet = (preference === 'INSTANT_FIAT' ? (isAddress(requestedWallet) ? requestedWallet : INTERNAL_EVM_RECIPIENT) : requestedWallet) as `0x${string}`
  if (!displayName) throw ngPosRequestError(400, 'Merchant name is required.')
  if (needsEvmWallet && !isAddress(wallet)) throw ngPosRequestError(400, 'Enter a valid Circle EVM wallet address.')
  if (needsSolanaWallet && !isSolanaAddress(solanaWallet)) throw ngPosRequestError(400, 'Enter a valid Circle Solana wallet address.')

  let bankName = cleanText(body.bank_name, 'Nigerian bank')
  let rawBankCode = cleanText(body.bank_code, '')
  let accountNumber = normalizePayoutAccount(body.account_number, currency, body.bank_code)
  let accountName = cleanText(body.account_name, '')
  if (preference === 'INSTANT_FIAT' && body.use_saved_bank === true) {
    const savedBankMerchant = Object.values(store.merchants)
      .filter(item => item.owner_id === ownerId && item.country === country && Boolean(item.encrypted_bank_details))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0]
    if (!savedBankMerchant?.encrypted_bank_details) {
      throw ngPosRequestError(400, 'No verified bank account is saved yet.')
    }
    const savedBank = decryptBankDetails(savedBankMerchant.encrypted_bank_details)
    bankName = savedBankMerchant.bank_name || bankName
    rawBankCode = savedBank.bank_code
    accountNumber = savedBank.account_number
    accountName = savedBank.account_name
  }
  if (preference === 'INSTANT_FIAT') {
    const { assertBankAccountMatchesPocketName } = await import('./pocket/verified-bank-name.js')
    const { verification } = await assertBankAccountMatchesPocketName(req, { currency, bank_code: rawBankCode, bank_name: bankName, account_number: accountNumber })
    accountName = verification.account_name
    rawBankCode = verification.bank_code || rawBankCode
  }
  const bankCode = rawBankCode ? await resolvePaycrestInstitutionCode({ bankCode: rawBankCode, bankName, currency }) : ''
  const hasBank = Boolean(bankCode && Boolean(normalizePayoutAccount(accountNumber, currency, bankCode)) && accountName)
  if (preference === 'INSTANT_FIAT' && !hasBank) {
    throw ngPosRequestError(400, 'Verify a bank account before creating a bank-settled XPay terminal.')
  }
  const now = new Date().toISOString()
  const merchant: MerchantProfile = {
    merchant_id: idempotentResourceId('pos', ownerId, idempotencyKey),
    owner_id: ownerId || undefined,
    owner_email: ownerEmail || undefined,
    owner_first_name: ownerFirstName || undefined,
    owner_last_name: ownerLastName || undefined,
    display_name: displayName,
    country,
    payout_preference: preference,
    circle_smart_wallet_address: wallet,
    solana_wallet_address: needsSolanaWallet ? solanaWallet : undefined,
    supported_networks: supportedNetworks,
    ...(verifiedNetworkWallets?{network_wallets:verifiedNetworkWallets}:{}),
    kyc_status: 'UNVERIFIED',
    settlement_enabled: true,
    source: 'pos',
    created_at: now,
    updated_at: now,
    idempotency_key: idempotencyKey,
  }

  if (hasBank) {
    merchant.encrypted_bank_details = encryptBankDetails({
      bank_code: bankCode,
      account_number: accountNumber,
      account_name: accountName,
    })
    merchant.bank_code = bankCode
    merchant.bank_name = bankName
    merchant.bank_last4 = accountNumber.slice(-4)
    merchant.bank_account_name = accountName
  }

  const response = { ok: true, merchant: await publicMerchant(merchant) }
  merchant.creation_response = response
  store.merchants[merchant.merchant_id] = merchant
  await writeStore(store)
  await recordCirclePocketAction({
    ownerId: createHash('sha256').update(`privy:${ownerId}`.toLowerCase()).digest('hex').slice(0, 32),
    idempotencyKey,
    action: 'create-pos-terminal',
    status: 'completed',
    resourceId: merchant.merchant_id,
    metadata: { payoutPreference: preference, networks: supportedNetworks.join(',') },
  })
  return response
}

// Internal only. The HTTP handler never accepts identity from the request body or headers.
export type BankReviewContext = {
  gatewayDirect?: boolean
  rates?: import('./pocket/spending-limits.js').BankReviewRates
  quote?: Promise<Awaited<ReturnType<typeof readBankQuote>> | null>
  identity: { userId: string; email: string }
  mark: (stage: string) => void
}
export async function createNgPosBankReceive(req: Request, body: Record<string, unknown> = req.body ?? {}, review?: BankReviewContext) {
  if (body.country !== undefined && !['NG','UG','KE','TZ'].includes(String(body.country))) throw ngPosRequestError(400, 'Unsupported payout country.')
  const country = body.country === 'TZ' ? 'TZ' : body.country === 'KE' ? 'KE' : body.country === 'UG' ? 'UG' : 'NG'
  if ((country === 'KE' || country === 'TZ') && body.direct_payout !== true) throw ngPosRequestError(400, 'This country is available for direct transfers only.')
  const currency = pocketFiatCurrency(country)
  const session = review?.identity ?? await verifiedPrivyUser(req)
  const ownerId = session.userId
  await requirePocketBasicKyc(ownerId)
  if (review && body.direct_payout === true) {
    // Check capacity only for the actual debit during bank review.
    review.quote ??= readBankQuote(currency, baseStablecoin(body.source_asset)).catch(() => null)
  }
  const idempotencyKey = creationIdempotencyKey(req, body)
  if (!idempotencyKey) throw ngPosRequestError(400, 'Missing or invalid idempotency key.')
  const directPayout = body.direct_payout === true
  const newDirect = review && directPayout && HAS_DURABLE_STORE && !body.use_saved_bank &&
    !await readDurableJson<MerchantProfile>(NG_POS_STORE_KEY,['merchants',idempotentResourceId('bank',ownerId,idempotencyKey)])
  const store:Store = newDirect ? {merchants:{},intents:{},bank_send_links:{}} : await readStore()
  const sourceToken = baseStablecoin(body.source_asset)
  if (sourceToken === 'USDT' && !usdtPayoutAllowed({wallet:body.wallet_address,account:body.account_number,bankCode:body.bank_code,amount:body.amount})) throw ngPosRequestError(503, 'USDT bank payouts are not available yet.')
  if (sourceToken === 'USDT' && country !== 'NG') throw ngPosRequestError(400, 'USDT bank payouts currently support Nigeria only.')
  if (sourceToken === 'USDT' && !directPayout) throw ngPosRequestError(400, 'USDT requires a direct bank payout.')
  const merchantSource = directPayout ? 'bank-withdraw' : 'bank-receive'
  const existingMerchant = Object.values(store.merchants).find(merchant => (
    merchant.owner_id === ownerId && merchant.source === merchantSource && merchant.idempotency_key === idempotencyKey
  ))
  const flexibleAmount = body.flexible_amount === true || body.flexible_amount === 'true'
  const amount = cleanAmount(body.amount)
  if (existingMerchant && existingMerchant.country !== country) throw ngPosRequestError(409, 'This payment retry belongs to another payout country.')
  if (existingMerchant?.creation_response) {
    const replayLink = (existingMerchant.creation_response as any)?.link
    const replayIntentId = cleanText(replayLink?.intent_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
    const replayIntent = replayIntentId ? store.intents?.[replayIntentId] : undefined
    if (replayIntent && baseStablecoin(replayIntent.source_token) !== sourceToken) throw ngPosRequestError(409, 'This retry belongs to another payment asset.')
    const replayExpiry = Date.parse(replayIntent?.expires_at || '')
    const expiredDirectPayout = directPayout && (!Number.isFinite(replayExpiry) || replayExpiry <= Date.now())
    if (!expiredDirectPayout) return { ...existingMerchant.creation_response, replayed: true }
    if (replayIntentId && !flexibleAmount && amount) {
      const now = new Date().toISOString()
      const amountNgnText = amount.toFixed(2)
      store.intents ??= {}
      store.intents[replayIntentId] = {
        ...(replayIntent ?? {}),
        intent_id: replayIntentId,
        merchant_id: existingMerchant.merchant_id,
        amount_ngn: amountNgnText,
      fiat_currency: currency,
        estimated_amount_usdc: '',
        fx_rate_ngn_per_usdc: '',
        source: merchantSource,
        created_at: now,
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      }
      existingMerchant.updated_at = now
      existingMerchant.creation_response = {
        ...existingMerchant.creation_response,
        link: { ...replayLink, intent_id: replayIntentId, amount_ngn: amountNgnText },
      }
      await writeStore(store)
      return { ...existingMerchant.creation_response, replayed: true, renewed: true }
    }
  }
  const suppliedOwnerEmail = cleanText(body.owner_email, '').toLowerCase()
  if (session.email && suppliedOwnerEmail && session.email !== suppliedOwnerEmail) {
    throw ngPosRequestError(403, 'Signed-in email does not match this payout profile.')
  }
  const ownerEmail = session.email || suppliedOwnerEmail
  const ownerFirstName = cleanText(body.owner_first_name, '')
  const ownerLastName = cleanText(body.owner_last_name, '')
  const displayName = cleanText(body.display_name || body.memo, directPayout ? 'Direct bank payout' : 'Bank receive')
  const useSavedBank = body.use_saved_bank === true || body.use_saved_bank === 'true'
  const savedBankMerchant = useSavedBank
    ? Object.values(store.merchants ?? {})
        .filter(item => item.owner_id === ownerId && item.country === country && Boolean(item.encrypted_bank_details))
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0]
    : undefined
  if (useSavedBank && !savedBankMerchant?.encrypted_bank_details) {
    throw ngPosRequestError(404, 'No verified bank account is saved yet. Open Receive to Bank and verify one first.')
  }
  const savedBank = savedBankMerchant?.encrypted_bank_details
    ? decryptBankDetails(savedBankMerchant.encrypted_bank_details)
    : undefined
  const bankName = savedBankMerchant?.bank_name || cleanText(body.bank_name, 'Nigerian bank')
  const bankCode = savedBank?.bank_code
    || await resolvePaycrestInstitutionCode({ bankCode: cleanText(body.bank_code, ''), bankName, currency })
  const accountNumber = savedBank?.account_number
    || normalizePayoutAccount(body.account_number, currency, body.bank_code)
  const accountName = savedBank?.account_name || cleanText(body.account_name, '')
  if (!ownerEmail) throw ngPosRequestError(401, 'Sign in to create bank receive links.')
  if (!flexibleAmount && !amount) throw ngPosRequestError(400, 'Enter a valid payout amount.')
  if (!bankCode || !normalizePayoutAccount(accountNumber, currency, bankCode) || !accountName) {
    throw ngPosRequestError(400, 'Verify the payout account first.')
  }
  if (!isPaycrestConfigured()) throw ngPosRequestError(400, 'Paycrest is not configured for bank receive yet.')

  const now = new Date().toISOString()
  const merchant: MerchantProfile = {
    merchant_id: idempotentResourceId('bank', ownerId, idempotencyKey),
    owner_id: ownerId,
    owner_email: ownerEmail,
    owner_first_name: ownerFirstName || undefined,
    owner_last_name: ownerLastName || undefined,
    display_name: displayName,
    country,
    payout_preference: 'INSTANT_FIAT',
    encrypted_bank_details: encryptBankDetails({ bank_code: bankCode, account_number: accountNumber, account_name: accountName }),
    bank_name: bankName,
    bank_code: bankCode,
    bank_last4: accountNumber.slice(-4),
    bank_account_name: accountName,
    circle_smart_wallet_address: INTERNAL_EVM_RECIPIENT,
    supported_networks: ['base'],
    kyc_status: 'UNVERIFIED',
    settlement_enabled: true,
    source: merchantSource,
    created_at: now,
    updated_at: now,
    idempotency_key: idempotencyKey,
  }
  store.merchants[merchant.merchant_id] = merchant
  let intentId = ''
  let amountNgnText = ''
  let amountUsdcText = ''
  let rateText = ''
  let source = 'paycrest'
  if (!flexibleAmount) {
    const amountNgn = amount as number
    amountNgnText = amountNgn.toFixed(2)
    if (!directPayout) {
      const payoutQuote = await resolveNgnPayoutQuote(amountNgn, currency, currency)
      const { rate, amountUsdc } = payoutQuote
      source = payoutQuote.source
      amountUsdcText = amountUsdc.toFixed(6).replace(/\.?0+$/, '')
      rateText = rate.toFixed(2)
    }
    intentId = idempotentResourceId('intent', ownerId, idempotencyKey)
    store.intents ??= {}
    store.intents[intentId] = {
      source_token: sourceToken,
      intent_id: intentId,
      merchant_id: merchant.merchant_id,
      amount_ngn: amountNgnText,
        fiat_currency: currency,
      estimated_amount_usdc: amountUsdcText,
      fx_rate_ngn_per_usdc: rateText,
      source: merchantSource,
      created_at: now,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    }
  }
  const pay_url = buildPayUrl(req, merchant, 'base', amountUsdcText, amountNgnText, 'INSTANT_FIAT', body.client_origin, merchantSource === 'bank-withdraw' ? intentId || undefined : undefined, 'bank-receive')
  const response = {
    ok: true,
    link: {
      payment_url: pay_url,
      dashboard_url: buildDashboardUrl(req, merchant, body.client_origin),
      merchant_id: merchant.merchant_id,
      intent_id: intentId || undefined,
      amount_ngn: amountNgnText || undefined,
      estimated_amount_usdc: amountUsdcText,
      fx_rate_ngn_per_usdc: rateText || undefined,
      fx_source: source,
      bank_name: merchant.bank_name,
      bank_last4: merchant.bank_last4,
      bank_account_name: merchant.bank_account_name,
    },
  }
  merchant.creation_response = response
  if (review && directPayout && intentId && store.intents?.[intentId] && HAS_DURABLE_STORE) {
    const {insertAuditedDraft} = await import('./pocket/bank-review-storage.js')
    const audit = {
      id:intentId, action:'prepare-direct-bank-payout', status:'completed', resourceId:merchant.merchant_id,
      ownerId:createHash('sha256').update(`privy:${ownerId}`.toLowerCase()).digest('hex').slice(0,32),
      idempotencyKey, metadata:{amount:amountNgnText,network:'base'}, createdAt:Date.parse(now),updatedAt:Date.parse(now)
    }
    const inserted = await queryDurablePostgres(insertAuditedDraft, [NG_POS_STORE_KEY,
      JSON.stringify({[merchant.merchant_id]:merchant}),JSON.stringify({[intentId]:store.intents[intentId]}),
      merchant.merchant_id,intentId,NG_POS_STORE_KEY+":bank-draft-audit:"+intentId,JSON.stringify(audit)])
    if (inserted.rowCount !== 1) throw ngPosRequestError(409,'This transfer is already being prepared. Try again shortly.')
    review.mark('draft')
    return response
  }
  await writeStore(store)
  review?.mark('draft')
  await recordCirclePocketAction({
    ownerId: createHash('sha256').update(`privy:${ownerId}`.toLowerCase()).digest('hex').slice(0, 32),
    idempotencyKey,
    action: directPayout ? 'prepare-direct-bank-payout' : 'create-bank-receive-paylink',
    status: 'completed',
    resourceId: merchant.merchant_id,
    metadata: { amount: amountNgnText || 'payer-selected', network: 'base' },
  })
  return response
}

export async function createNgPosBankSend(
  req: Request,
  body: Record<string, unknown> = req.body ?? {},
  options: { allowServiceRequest?: boolean } = {},
) {
  const serviceRequest = options.allowServiceRequest === true && isPolydeskServiceRequest(req)
  const session = serviceRequest ? null : await verifiedPrivyUser(req)
  // Service-token calls live in a dedicated namespace and can never claim a Privy owner.
  const ownerId = session?.userId || 'polydesk-service'
  const idempotencyKey = creationIdempotencyKey(req, body)
  if (!idempotencyKey) throw ngPosRequestError(400, 'Missing or invalid idempotency key.')
  const store = await readStore()
  const existingLink = Object.values(store.bank_send_links ?? {}).find(link => (
    link.owner_id === ownerId && link.idempotency_key === idempotencyKey
  ))
  if (existingLink?.creation_response) return { ...existingLink.creation_response, replayed: true }
  const suppliedOwnerEmail = cleanText(body.owner_email, '').toLowerCase()
  if (session?.email && suppliedOwnerEmail && session.email !== suppliedOwnerEmail) {
    throw ngPosRequestError(403, 'Signed-in email does not match this funding profile.')
  }
  const ownerEmail = session?.email || suppliedOwnerEmail
  const ownerFirstName = cleanText(body.owner_first_name, '')
  const ownerLastName = cleanText(body.owner_last_name, '')
  const displayName = cleanText(body.display_name || body.memo, 'Bank to USDC')
  const flexibleAmount = body.flexible_amount === true || body.flexible_amount === 'true'
  const amount = cleanAmount(body.amount)
  const destinationNetwork = parseBankSendNetwork(body.network)
  const destinationAddress = cleanText(body.destination_address, '') as `0x${string}`
  if (!ownerEmail) throw ngPosRequestError(401, 'Sign in to create bank-to-USDC links.')
  if (!isAddress(destinationAddress)) throw ngPosRequestError(400, 'Enter a valid USDC recipient wallet.')
  if (!flexibleAmount && !amount) throw ngPosRequestError(400, 'Enter a valid Naira amount.')
  if (!isPaycrestConfigured()) throw ngPosRequestError(400, 'Paycrest is not configured for bank-to-USDC links yet.')

  const now = new Date().toISOString()
  const link: BankSendLink = {
    link_id: idempotentResourceId('send', ownerId, idempotencyKey),
    owner_id: ownerId,
    owner_email: ownerEmail,
    owner_first_name: ownerFirstName || undefined,
    owner_last_name: ownerLastName || undefined,
    display_name: displayName,
    amount_ngn: flexibleAmount || !amount ? undefined : amount.toFixed(2),
    flexible_amount: flexibleAmount,
    destination_network: destinationNetwork,
    destination_address: destinationAddress,
    country: 'NG',
    source: 'bank-send',
    created_at: now,
    updated_at: now,
    idempotency_key: idempotencyKey,
  }
  store.bank_send_links ??= {}
  store.bank_send_links[link.link_id] = link
  const payUrl = buildBankSendPayUrl(req, link, body.client_origin)
  const response = {
    ok: true,
    link: {
      payment_url: payUrl,
      dashboard_url: `${originFromRequest(req, body.client_origin)}/dashboard?src=ngpos`,
      link_id: link.link_id,
      amount_ngn: link.amount_ngn,
      flexible_amount: Boolean(link.flexible_amount),
      destination_network: link.destination_network,
      destination_address: link.destination_address,
    },
  }
  link.creation_response = response
  await writeStore(store)
  if (session) {
    await recordCirclePocketAction({
      ownerId: createHash('sha256').update(`privy:${ownerId}`.toLowerCase()).digest('hex').slice(0, 32),
      idempotencyKey,
      action: 'create-bank-send-paylink',
      status: 'completed',
      resourceId: link.link_id,
      metadata: { amount: link.amount_ngn || 'payer-selected', network: link.destination_network },
    })
  }
  return response
}

export default async function handler(req: Request, res: Response) {
  return handleNgPos(req, res)
}

export async function handleNgPos(req: Request, res: Response, review?: BankReviewContext) {
  try {
    if (req.method === 'GET') {
      const merchantId = cleanText(req.query.merchant_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      if (!merchantId) return res.status(400).json({ ok: false, error: 'Missing merchant_id' })
      const store = await readStore()
      const merchant = store.merchants[merchantId]
      if (!merchant || await isPosRetired(merchantId)) return res.status(404).json({ ok: false, error: 'This QR is no longer available.' })
      const terminalId=await legacyXPayTerminal(merchantId,merchant.idempotency_key)
      if(req.query.view==='pocket-scan') {
        const raw=typeof req.query.code==='string'?req.query.code:''
        let intentId=''
        try { intentId=new URL(raw).searchParams.get('intent')||'' } catch { return res.status(400).json({ok:false,error:'Invalid checkout link.'}) }
        if(terminalId&&!intentId&&!new URL(raw).searchParams.get('xpay_checkout_id'))return res.json({ok:true,terminalId})
        try { res.setHeader('Cache-Control','no-store');return res.json({ok:true,...resolvePocketPosCheckout(merchant,raw,intentId?store.intents?.[intentId]:undefined)}) }
        catch(error){return res.status(400).json({ok:false,error:error instanceof Error?error.message:'Checkout unavailable.'})}
      }
      return res.json({ ok: true, terminalId, merchant: await publicMerchant(merchant) })
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'Method not allowed' })
    }

    const body = req.body ?? {}
    const action = cleanText(body.action, '')

    if (action === 'institutions') {
      return res.json({ ok: true, institutions: await listNgPosInstitutions(body.currency) })
    }

    if (action === 'savedBankReceiveProfile') {
      const ownerId = await verifiedPrivyUserId(req)
      const store = await readStore()
      const merchant = Object.values(store.merchants ?? {})
        .filter(item => item.owner_id === ownerId && Boolean(item.encrypted_bank_details))
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0]
      if (!merchant) return res.status(404).json({ ok: false, error: 'No verified bank account is saved yet.' })
      return res.json({
        ok: true,
        profile: {
          merchant_id: merchant.merchant_id,
          bank_name: merchant.bank_name || 'Verified bank',
          bank_last4: merchant.bank_last4 || '',
          bank_account_name: merchant.bank_account_name || '',
        },
      })
    }

    if (action === 'listHistory') {
      const privyUserId = await verifiedPrivyUserId(req)
      return res.json({ ok: true, ...await listNgPosHistoryForOwner(privyUserId) })
    }

    if (action === 'verifyAccount') {
      return res.json({ ok: true, ...await verifyNgPosBankAccount(body) })
    }

    if (action === 'createMerchant') {
      return res.json(await createNgPosMerchant(req, body))
    }

    if (action === 'createBankReceive') {
      return res.json(await createNgPosBankReceive(req, body))
    }

    if (action === 'createBankSend') {
      return res.json(await createNgPosBankSend(req, body, { allowServiceRequest: true }))
    }

    if (action === 'quote') {
      const merchantId = cleanText(body.merchant_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      const requestedSettlementType = parseSettlementType(body.settlement_type)
      const amountCurrency = body.amount_currency === 'USDC' ? 'USDC' : validPayoutCurrency(body.amount_currency) ? body.amount_currency : 'NGN'
      const amount = cleanAmount(body.amount)
      if (!merchantId || !amount) return res.status(400).json({ ok: false, error: 'Missing merchant or amount.' })

      const store = await readStore()
      const merchant = store.merchants[merchantId]
      if (!merchant || !merchant.settlement_enabled || await isPosRetired(merchant.merchant_id)) return res.status(404).json({ ok: false, error: 'Merchant is not available.' })
      if(!body.xpay_checkout_id&&await legacyXPayTerminal(merchantId,merchant.idempotency_key))return res.status(409).json({ok:false,error:'Reopen this QR to use the business terminal.'})
      if(body.xpay_checkout_id)await assertUnifiedXPayDestination(body.xpay_checkout_id,merchantId,merchant.updated_at)
      const fiatCurrency = pocketFiatCurrency(merchant.country)
      if (amountCurrency !== 'USDC' && amountCurrency !== fiatCurrency) return res.status(400).json({ ok: false, error: 'Amount currency does not match this terminal.' })
      if (requestedSettlementType !== merchant.payout_preference) {
        return res.status(400).json({ ok: false, error: 'Settlement selection does not match this terminal configuration.' })
      }
      const settlementType = merchant.payout_preference
      if (settlementType === 'INSTANT_FIAT' && !merchant.encrypted_bank_details) {
        return res.status(400).json({ ok: false, error: 'Bank settlement is not configured for this merchant.' })
      }
      const network = requestedNetwork(body.network, merchant)
      if(body.xpay_checkout_id)await assertUnifiedXPayPaymentRoute(body.xpay_checkout_id,merchantId,merchant.updated_at,network,'USDC')
      if (settlementType === 'INSTANT_FIAT' && network !== 'base') {
        return res.status(400).json({ ok: false, error: 'Local payout currently supports Base USDC only.' })
      }
      if (network === 'solana' && !merchant.solana_wallet_address) {
        return res.status(400).json({ ok: false, error: 'Solana is not configured for this merchant.' })
      }
      if (isEvmPosNetwork(network) && !isAddress(merchant.circle_smart_wallet_address)) {
        return res.status(400).json({ ok: false, error: 'EVM payment is not configured for this merchant.' })
      }

      const payoutQuote = settlementType === 'INSTANT_FIAT'
        ? await resolveNgnPayoutQuote(amount, amountCurrency, fiatCurrency)
        : { ...(await getPosFiatRate(fiatCurrency)), amountNgn: amountCurrency === fiatCurrency ? amount : 0, amountUsdc: amountCurrency === 'USDC' ? amount : 0 }
      const { rate, source } = payoutQuote
      const amountNgn = amountCurrency === fiatCurrency ? amount : amount * rate
      const amountUsdc = amountCurrency === 'USDC' ? amount : amount / rate
      const amountUsdcText = amountUsdc.toFixed(6).replace(/\.?0+$/, '')
      const quoteId = randomBytes(10).toString('base64url')
      const intentId = settlementType === 'INSTANT_FIAT' ? randomBytes(12).toString('base64url') : ''
      const intentSource = merchant.source === 'bank-withdraw' ? 'bank-withdraw' : merchant.source === 'bank-receive' ? 'bank-receive' : 'pos'
      let fiatExecutionReady = true
      let paymentExecutionId = ''
      if (settlementType === 'INSTANT_FIAT') {
        if (!isPaycrestConfigured()) return res.status(400).json({ ok: false, error: 'Paycrest is not configured for local settlement yet.' })
        store.intents ??= {}
        store.intents[intentId] = {
          xpay_checkout_id: body.xpay_checkout_id || undefined,
          intent_id: intentId,
          merchant_id: merchant.merchant_id,
          fiat_currency: fiatCurrency,
          amount_ngn: amountNgn.toFixed(2),
          estimated_amount_usdc: amountUsdcText,
          fx_rate_ngn_per_usdc: rate.toFixed(2),
          source: intentSource,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + (body.xpay_checkout_id ? 15 : 10) * 60_000).toISOString(),
        }
        if (intentSource === 'pos' && merchant.owner_id) {
          const execution = await preparePosSettlementExecution({
            ownerId: merchant.owner_id,
            merchantId: merchant.merchant_id,
            intentId,
            amountUsdc: amountUsdcText,
          })
          paymentExecutionId = execution.id
        }
        await writeStore(store)
        fiatExecutionReady = true
      }

      return res.json({
        ok: true,
        quote: {
          quote_id: quoteId,
          merchant_id: merchant.merchant_id,
          network,
          supported_networks: merchantNetworks(merchant),
          settlement_type: settlementType,
          fiat_currency: fiatCurrency,
          amount_ngn: amountNgn.toFixed(2),
          amount_usdc: amountUsdcText,
          fx_rate_ngn_per_usdc: rate.toFixed(2),
          fx_source: source,
          expires_at: new Date(Date.now() + (settlementType === 'INSTANT_FIAT' ? (body.xpay_checkout_id ? 15 : 10) * 60_000 : 60_000)).toISOString(),
          pay_url: buildPayUrl(req, merchant, network, amountUsdcText, amountNgn.toFixed(2), settlementType, body.client_origin, intentId, merchant.source === 'bank-receive' ? 'bank-receive' : 'pos'),
          fiat_execution_ready: fiatExecutionReady,
          offramp_provider: settlementType === 'INSTANT_FIAT' ? 'paycrest' : undefined,
          intent_id: intentId || undefined,
          payment_execution_id: paymentExecutionId || undefined,
          bank_name: settlementType === 'INSTANT_FIAT' ? merchant.bank_name : undefined,
          bank_last4: settlementType === 'INSTANT_FIAT' ? merchant.bank_last4 : undefined,
          bank_account_name: settlementType === 'INSTANT_FIAT' ? merchant.bank_account_name : undefined,
        },
      })
    }

    if (action === 'bankSendQuote') {
      const linkId = cleanText(body.link_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      const amount = cleanAmount(body.amount)
      if (!linkId) return res.status(400).json({ ok: false, error: 'Missing bank-to-USDC link.' })
      if (!amount) return res.status(400).json({ ok: false, error: 'Enter a valid Naira amount.' })
      if (!isPaycrestConfigured()) return res.status(400).json({ ok: false, error: 'Paycrest is not configured for bank-to-USDC quotes yet.' })

      const store = await readStore()
      const link = store.bank_send_links?.[linkId]
      if (!link) return res.status(404).json({ ok: false, error: 'Bank-to-USDC link was not found.' })
      if (!link.flexible_amount && link.amount_ngn && Math.abs(Number(link.amount_ngn) - amount) > 0.01) {
        return res.status(400).json({ ok: false, error: 'This payment link requires the exact Naira amount.' })
      }

      const rate = await getPaycrestOnrampRate({
        network: link.destination_network,
        token: 'USDC',
        fiat: 'NGN',
        amount: '1',
      })
      const amountUsdc = amount / rate
      if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) {
        return res.status(400).json({ ok: false, error: 'Paycrest did not return a usable bank-to-USDC quote.' })
      }
      return res.json({
        ok: true,
        quote: {
          link_id: link.link_id,
          amount_ngn: amount.toFixed(2),
          amount_usdc: amountUsdc.toFixed(6).replace(/\.?0+$/, ''),
          fx_rate_ngn_per_usdc: rate.toFixed(2),
          fx_source: 'paycrest',
          destination_network: link.destination_network,
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
      })
    }

    if (action === 'createOfframpOrder') {
      const intentId = cleanText(body.intent_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      const refundAddress = cleanText(body.refund_address, '') as `0x${string}`
      const payerEmail = cleanText(body.payer_email, '')
      const payerWallet = cleanText(body.payer_wallet, '') as `0x${string}`
      let payerName = cleanText(body.payer_name, '')
      if (!intentId || !isAddress(refundAddress)) return res.status(400).json({ ok: false, error: 'Circle wallet is required before creating naira settlement.' })
      const [currentOrder, currentStore] = await Promise.all([
        getPaycrestPosOrder(intentId),
        readStore(review?.gatewayDirect ? {intentId,ownerId:review.identity.userId} : undefined),
      ])
      let existing = currentOrder
      review?.mark('orderLookup')
      // Hosted checkout already created this payout server-side. Restoring it does
      // not collect another payer name; authentication and KYC still run below.
      const ensurePayable = body.ensure_payable === true
      const store = currentStore
      const intent = store.intents?.[intentId]
      const merchant = intent ? store.merchants[intent.merchant_id] : undefined
      if(!intent?.xpay_checkout_id&&!payerName&&existing?.source!=='hosted-checkout')return res.status(400).json({ok:false,error:'Payer name is required before creating naira settlement.'})
      if(intent?.xpay_checkout_id&&!existing?.tx_hash)await assertUnifiedXPayDestination(intent.xpay_checkout_id,intent.merchant_id,merchant?.updated_at || '',true)
      if (!existing && merchant && await isPosRetired(merchant.merchant_id)) return res.status(410).json({ok:false,error:'This collection is closed.'})
      let capacityQuote: Awaited<ReturnType<typeof readBankQuote>> | undefined
      const payerIdentity=review?.identity ?? await verifiedPrivyUser(req)
      if(intent?.xpay_checkout_id)payerName=await verifiedQrCheckoutPayer(req,payerIdentity.userId,refundAddress,payerWallet,Boolean(existing))
      else if(existing?.source==='hosted-checkout'||existing?.source==='ngpos'||intent?.source==='pos'){
        try{await requirePocketBasicKyc(payerIdentity.userId)}catch(error){if((error as {code?:string}).code==='KYC_BASIC_REQUIRED')throw Object.assign(Error('Complete Basic verification for online and QR purchases.'),{status:403,code:'KYC_PURCHASE_REQUIRED'});throw error}
      }else await requirePocketBasicKyc(payerIdentity.userId)
      if(existing&&['hosted-checkout','ngpos'].includes(existing.source||''))await checkCheckoutBuyerAllowance(payerIdentity.userId,existing,true)
      else if (intent && intent.source !== 'pos') {
        const currency = pocketFiatCurrency(merchant?.country)
        let usdc = intent.estimated_amount_usdc
        if (intent.source === 'bank-withdraw') {
          // Direct drafts intentionally omit FX. Reuse a saved debit when available.
          if (existing) usdc = existing.amount_usdc
          else {
            review?.mark('eligibility')
            const asset=baseStablecoin(intent.source_token)
            const warm=await review?.quote
            if(review?.quote && !warm)return res.status(503).json({ok:false,error:'Bank rates are unavailable. Try again shortly.'})
            const quote=warm && warm.currency===currency && (warm.asset??'USDC')===asset &&
              !warm.stale && warm.expiresAt>Date.now() ? warm : await readBankQuote(currency,asset)
            review?.mark('rate')
            if (quote.stale || quote.expiresAt <= Date.now() || !Number.isFinite(quote.rate) || quote.rate <= 0) {
              return res.status(503).json({ ok: false, error: 'Bank rates are unavailable. Try again shortly.' })
            }
            const minimum = quote.bankMinimumFiat
            if (Number(intent.amount_ngn) < minimum) {
              return res.status(400).json({ ok: false, code: 'BANK_AMOUNT_BELOW_MINIMUM',
                error: 'Minimum transfer is ' + currency + ' ' + minimum.toLocaleString('en-US') + ' at the current rate.' })
            }
            usdc = (Number(intent.amount_ngn) / quote.rate).toFixed(6)
            if(review && asset==='USDC')capacityQuote=quote
          }
        }
        await reservePocketBankAllowance(payerIdentity.userId, { id: intentId, amount: intent.amount_ngn, currency, usdc, token: baseStablecoin(intent.source_token) }, true, Boolean(review), capacityQuote, review?.rates)
      }
      review?.mark('allowanceCheck')
      if (existing && !ensurePayable) {
        const execution = await syncOwnedPosExecution(existing)
        return res.json({ ok: true, order: existing, payment_execution: execution ? { id: execution.id, state: execution.state } : undefined })
      }
      if (existing && ensurePayable) {
        const reconciled = await reconcilePaycrestOrderPayment(existing.intent_id, { allowTerminalScan: true }).catch(() => null)
        existing = reconciled?.order ?? existing
        const status = cleanText(existing.status, '').toLowerCase()
        const validUntil = Date.parse(existing.valid_until || '')
        const hasSafePaymentWindow = Number.isFinite(validUntil) && validUntil > Date.now() + 90_000
        const funded = Boolean(existing.tx_hash) || ['deposited', 'pending', 'fulfilling', 'fulfilled', 'validated', 'settling', 'settled', 'refunding', 'refunded'].includes(status)
        if (funded) {
          return res.status(409).json({ ok: false, error: 'This payout already has a submitted deposit. Check its status before trying again.' })
        }
        if (status === 'initiated' && hasSafePaymentWindow) {
          const execution = await syncOwnedPosExecution(existing)
          return res.json({ ok: true, order: existing, payment_execution: execution ? { id: execution.id, state: execution.state } : undefined })
        }
      }
      if (intent?.xpay_checkout_id&&Date.parse(intent.expires_at)<=Date.now())return res.status(410).json({ok:false,error:'Payment session expired. Reopen the QR to start again.'})
      if (!intent) return res.status(404).json({ ok: false, error: 'XPay settlement intent expired. Start this payment again.' })
      if (!existing && new Date(intent.expires_at).getTime() < Date.now()) return res.status(400).json({ ok: false, error: 'XPay settlement intent expired. Start this payment again.' })
      if (!merchant?.encrypted_bank_details) return res.status(404).json({ ok: false, error: 'Merchant bank payout is not available.' })
      const bank = decryptBankDetails(merchant.encrypted_bank_details)
      const bankCode = await resolvePaycrestInstitutionCode({ bankCode: bank.bank_code, bankName: merchant.bank_name, currency: pocketFiatCurrency(merchant.country) })
      review?.mark('institution')
      const order = await createPaycrestOfframpOrder({
        intentId,
        merchantId: merchant.merchant_id,
        amountNgn: intent.amount_ngn,
        fiatCurrency: pocketFiatCurrency(merchant.country),
        estimatedAmountUsdc: intent.estimated_amount_usdc,
        token: baseStablecoin(intent.source_token),
        unifiedXPay: Boolean(intent.xpay_checkout_id),
        paymentExpiresAt: intent.xpay_checkout_id ? intent.expires_at : undefined,
        bankCode,
        accountNumber: bank.account_number,
        accountName: bank.account_name,
        bankName: merchant.bank_name,
        refundAddress,
        payerEmail,
        payerWallet: isAddress(payerWallet) ? payerWallet : refundAddress,
        payerName,
        source: intent.source === 'bank-withdraw' ? 'bank-withdraw' : intent.source === 'bank-receive' ? 'bank-receive' : 'ngpos',
        memo: payerName.slice(0, 40) || 'Hash PayLink',
        referenceSuffix: existing ? createHash('sha256').update(existing.paycrest_order_id).digest('hex').slice(0, 10) : undefined,
      }, review?.mark)
      // The provider's full debit, including fees, must pass before review.
      // Only bank-withdraw/authorize reserves the allowance.
      review?.mark('orderSave')
      if (intent.source === 'bank-withdraw') {
        await reservePocketBankAllowance(payerIdentity.userId, {
          id: intentId, amount: intent.amount_ngn, currency: pocketFiatCurrency(merchant.country),
          usdc: order.amount_usdc, token: baseStablecoin(intent.source_token),
        }, true, Boolean(review), capacityQuote, review?.rates)
      }
      if(order.source==='ngpos')await checkCheckoutBuyerAllowance(payerIdentity.userId,order,true)
      // Gateway deposits mint from zero. The dedicated payout worker verifies
      // the signed mint and handles refunds, not the wallet-transfer scanner.
      if(order.source!=='bank-withdraw'||!review?.gatewayDirect)schedulePaycrestOrderReconciliation(order.intent_id)
      const execution = await syncOwnedPosExecution(order)
      return res.json({ ok: true, order, payment_execution: execution ? { id: execution.id, state: execution.state } : undefined })
    }

    if (action === 'createBankSendOrder') {
      const linkId = cleanText(body.link_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      const amount = cleanAmount(body.amount)
      const refundBankName = cleanText(body.refund_bank_name, 'Nigerian bank')
      const refundBankCode = await resolvePaycrestInstitutionCode({ bankCode: cleanText(body.refund_bank_code, ''), bankName: refundBankName })
      const refundAccountNumber = cleanText(body.refund_account_number, '').replace(/\D/g, '').slice(0, 10)
      const refundAccountName = cleanText(body.refund_account_name, '')
      const payerEmail = cleanText(body.payer_email, '')
      const payerName = cleanText(body.payer_name, '')
      if (!linkId) return res.status(400).json({ ok: false, error: 'Missing bank-to-USDC link.' })
      if (!amount) return res.status(400).json({ ok: false, error: 'Enter a valid Naira amount.' })
      if (!refundBankCode || refundAccountNumber.length !== 10 || !refundAccountName) {
        return res.status(400).json({ ok: false, error: 'Verify your refund bank account first.' })
      }
      if (!isPaycrestConfigured()) return res.status(400).json({ ok: false, error: 'Paycrest is not configured for bank-to-USDC funding yet.' })

      const store = await readStore()
      const link = store.bank_send_links?.[linkId]
      if (!link) return res.status(404).json({ ok: false, error: 'Bank-to-USDC link was not found.' })
      if (!link.flexible_amount && link.amount_ngn && Math.abs(Number(link.amount_ngn) - amount) > 0.01) {
        return res.status(400).json({ ok: false, error: 'This payment link requires the exact Naira amount.' })
      }
      const intentId = randomBytes(12).toString('base64url')
      const order = await createPaycrestOnrampOrder({
        intentId,
        merchantId: link.link_id,
        amountNgn: amount.toFixed(2),
        destinationNetwork: link.destination_network,
        destinationAddress: link.destination_address,
        refundBankCode,
        refundAccountNumber,
        refundAccountName,
        refundBankName,
        payerEmail,
        payerName,
      })
      return res.json({ ok: true, order })
    }

    if (action === 'markOfframpPaid') {
      const id = cleanText(body.intent_id || body.order_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      const txHash = cleanText(body.tx_hash, '')
      if (!id || !/^0x[a-fA-F0-9]{64}$/.test(txHash)) return res.status(400).json({ ok: false, error: 'Valid order and tx hash are required.' })
      const existing = await getPaycrestPosOrder(id)
      if (!existing) return res.status(404).json({ ok: false, error: 'Paycrest XPay order not found.' })
      try {
        await verifyEvmUsdcTransfer({
          chain: 'base',
          txHash,
          recipient: existing.receive_address,
          token: baseStablecoin(existing.source_token),
          minAmount: existing.amount_usdc,
          ...(existing.source === 'bank-withdraw' ? {
            confirmation: 'base-included' as const,
            payer: existing.payer_wallet,
            notBefore: existing.created_at,
          } : {}),
        })
      } catch (error) {
        return res.status(409).json({ ok: false, error: error instanceof Error ? error.message : 'Payment could not be verified on-chain.' })
      }
      const order = await markPaycrestPosPayment({
        id,
        txHash,
        payerEmail: cleanText(body.payer_email, ''),
        payerWallet: cleanText(body.payer_wallet, ''),
      })
      if (!order) return res.status(404).json({ ok:false, error:'Paycrest XPay order not found.' })
      // Exact on-chain handoff is already verified and durable. Receipt repair
      // must not hold the bank confirmation sheet open behind another RPC scan.
      if (order.source === 'bank-withdraw') schedulePaycrestOrderReconciliation(id)
      const reconciled = order.source === 'bank-withdraw' ? null : await reconcilePaycrestOrderPayment(id).catch(() => null)
      const currentOrder = reconciled?.order ?? order
      const execution = await syncOwnedPosExecution(currentOrder)
      return res.json({
        ok: true,
        order: currentOrder,
        receipt: reconciled?.receipt ?? undefined,
        payment_execution: execution ? { id: execution.id, state: execution.state } : undefined,
      })
    }

    if (action === 'offrampStatus') {
      const id = cleanText(body.intent_id || body.order_id, '').replace(/[^a-zA-Z0-9_-]/g, '')
      if (!id) return res.status(400).json({ ok: false, error: 'Missing order id.' })
      let order = body.refresh ? await refreshPaycrestOrderStatus(id) : await getPaycrestPosOrder(id)
      if (!order) return res.status(404).json({ ok: false, error: 'Paycrest XPay order not found.' })
      let receipt: unknown
      if (body.refresh && order.source === 'bank-send') {
        receipt = await registerPaycrestBankSendReceipt(order).catch(() => null)
      } else if (body.refresh && order.source === 'bank-withdraw') {
        // Payment proof is checked directly by the Pocket status route. Receipt
        // repair must not delay a verified handoff or provider status response.
        schedulePaycrestOrderReconciliation(id)
      } else if (body.refresh) {
        const reconciled = await reconcilePaycrestOrderPayment(id, { allowTerminalScan: true }).catch(() => null)
        order = reconciled?.order ?? order
        receipt = reconciled?.receipt
      }
      const execution = await syncOwnedPosExecution(order)
      return res.json({ ok: true, order, receipt, payment_execution: execution ? { id: execution.id, state: execution.state } : undefined })
    }

    return res.status(400).json({ ok: false, error: 'Unknown action.' })
  } catch (err) {
    const error = err as Error & { status?: number;code?:string;remainingNgn?:number;dailyLimitNgn?:number;remainingUsd?:number;dailyLimitUsd?:number }
    const providerUnavailable = isPaycrestAmountUnavailable(error)
    const message = providerUnavailable ? 'Bank payout is unavailable for this amount. Try a different amount. Your money has not moved.' : error.message || 'XPay request failed'
    return res.status(providerUnavailable ? 503 : error.status ?? 500).json({ ok: false, error: message.slice(0, 220), ...(error.code?.startsWith('CHECKOUT_')?{code:error.code}:{}), ...(error.code?.startsWith('KYC_')?{code:error.code,remainingNgn:error.remainingNgn,dailyLimitNgn:error.dailyLimitNgn,remainingUsd:error.remainingUsd,dailyLimitUsd:error.dailyLimitUsd}:{}) })
  }
}

// Private recipient directory: only funded outgoing orders owned by this session.
export async function listPocketBankRecipients(ownerId: string, timings?:Record<string,number>) {
  const start=performance.now()
  if (!ownerId) return []
  const candidates = HAS_DURABLE_STORE
    ? (await queryDurablePostgres<{item:MerchantProfile}>((await import('./pocket/bank-recipient-storage.js')).recipientMerchants, [NG_POS_STORE_KEY, ownerId])).rows.map(row => row.item)
    : Object.values((await readStore()).merchants ?? {})
  const merchants = candidates.filter(m => m.owner_id === ownerId && m.source === 'bank-withdraw' && m.encrypted_bank_details)
  const selected=performance.now()
  if (timings) timings.merchants=Math.round(selected-start)
  const orders = await listRecipientOrders(merchants.map(m => m.merchant_id))
  const loaded=performance.now()
  if (timings) timings.orders=Math.round(loaded-selected)
  const lastUsed = new Map<string, number>()
  for (const order of orders) {
    if (!order.tx_hash) continue
    const timestamp = paycrestActivityTimestamp(order)
    lastUsed.set(order.merchant_id, Math.max(lastUsed.get(order.merchant_id) || 0, timestamp))
  }
  const recipients = new Map<string, { id: string; country: 'NG' | 'UG' | 'KE' | 'TZ'; bankCode: string; bankName: string; accountNumber: string; accountName: string; lastUsedAt: number }>()
  for (const merchant of merchants) {
    const lastUsedAt = lastUsed.get(merchant.merchant_id)
    if (!lastUsedAt) continue
    const bank = decryptBankDetails(merchant.encrypted_bank_details!)
    if (!bank.bank_code || !normalizePayoutAccount(bank.account_number, pocketFiatCurrency(merchant.country), bank.bank_code)) continue
    const id = merchant.merchant_id
    const key = bank.bank_code + ':' + bank.account_number
    if ((recipients.get(key)?.lastUsedAt || 0) >= lastUsedAt) continue
    recipients.set(key, { id, country: merchant.country || 'NG', bankCode: bank.bank_code, bankName: merchant.bank_name || bank.bank_code, accountNumber: bank.account_number, accountName: bank.account_name, lastUsedAt })
  }
  if (timings) timings.resolve=Math.round(performance.now()-loaded)
  return [...recipients.values()].sort((a,b) => b.lastUsedAt - a.lastUsedAt).slice(0,500)
}

/** Owned, active XPay destinations only; never return bank details or arbitrary redirects. */
export async function readPocketXPayReceivingAccount(owner:string,id:string) {
 const merchant=(await readStore()).merchants[id]
 if(!merchant||merchant.owner_id!==owner||merchant.source!=='pos'||merchant.payout_preference!=='INSTANT_FIAT'||!merchant.encrypted_bank_details||await isPosRetired(id))throw ngPosRequestError(404,'Receiving account not found.')
 const bank=decryptBankDetails(merchant.encrypted_bank_details)
 return {currency:pocketFiatCurrency(merchant.country),bankName:merchant.bank_name||bank.bank_code,accountNumber:bank.account_number,accountName:bank.account_name}
}
export async function listPocketXPayPosDestinations(owner:string) {
 const [store,retired]=await Promise.all([readStore(),readPosRetirements()])
 return Object.values(store.merchants).filter(m=>m.owner_id===owner&&m.source==='pos'&&!retired[m.merchant_id]&&m.settlement_enabled&&m.kyc_status!=='RESTRICTED').flatMap(m=>{
  try { resolvePocketPosCheckout(m,'https://app.hashpaylink.com/pos/ng?merchant_id='+encodeURIComponent(m.merchant_id)+'&n='+encodeURIComponent(m.supported_networks?.[0]||'base')) } catch { return [] }
  return [{id:m.merchant_id,name:m.display_name,kind:m.payout_preference==='INSTANT_FIAT'?'bank' as const:'stablecoins' as const,currency:m.payout_preference==='INSTANT_FIAT'?pocketFiatCurrency(m.country):'USDC',assets:['USDC'],networks:m.payout_preference==='INSTANT_FIAT'?['base']:normalizePosNetworks(m.supported_networks),revision:m.updated_at}]
 })
}

export async function listPocketUnifiedXPayPosPayments(owner:string,checkoutId?:string,legacyIds:string[]=[]):Promise<XPayHistoryEntry[]>{
 const store=await readStore()
 const merchants=Object.values(store.merchants).filter(m=>m.owner_id===owner&&(!m.source||m.source==='pos'))
 const ids=new Set(merchants.map(m=>m.merchant_id))
 const intents=new Set(Object.values(store.intents||{}).filter(i=>(!checkoutId||i.xpay_checkout_id===checkoutId||(!i.xpay_checkout_id&&legacyIds.includes(i.merchant_id)))&&ids.has(i.merchant_id)).map(i=>i.intent_id))
 const orders=await listPaycrestPosOrdersForMerchants([...ids])
 const bank:XPayHistoryEntry[]=orders.filter(o=>intents.has(o.intent_id)&&hasXPayBankFunding(o)).map(o=>({merchantName:store.merchants[o.merchant_id]?.display_name,id:o.intent_id,rail:'stablecoins',amount:o.merchant_net_fiat||o.amount_ngn,asset:o.fiat_currency||'NGN',state:o.status==='settled'?'successful':o.status==='refunded'?'refunded':o.status==='refunding'?'refunding':['failed','expired','cancelled','canceled'].includes(o.status)?'failed':'pending',createdAt:Date.parse(o.created_at),hash:o.tx_hash||undefined,network:'base',bankDelivery:o.status}))
 const receipts=await listRegisteredPaymentsForEventIds([...ids].map(id=>'ngpos-'+id))
 const wallet:XPayHistoryEntry[]=receipts.filter(p=>(!checkoutId||p.xpayCheckoutId===checkoutId||(!p.xpayCheckoutId&&legacyIds.some(id=>p.eventId==='ngpos-'+id)))&&!bank.some(b=>b.hash?.toLowerCase()===p.txHash.toLowerCase())).map(p=>({merchantName:store.merchants[p.eventId.replace(/^ngpos-/,'')]?.display_name,id:p.txHash,rail:'stablecoins',amount:p.merchantFees?.netAmount||p.amount,asset:'USDC',state:'successful',createdAt:p.ts,hash:p.txHash,network:p.chain}))
 return [...bank,...wallet]
}

export async function ownedPosSetupKey(owner:string,id:string){
 const merchant=(await readStore()).merchants[id]
 return merchant?.owner_id===owner&&merchant.source==='pos'?merchant.idempotency_key:undefined
}

export async function ownedPosSetupKeys(owner:string){return Object.fromEntries(Object.values((await readStore()).merchants).filter(m=>m.owner_id===owner).map(m=>[m.merchant_id,m.idempotency_key]))}

export async function readPosCryptoFeeContext(id:string,network:string){
 const merchant=(await readStore()).merchants[id]
 if(!merchant||await isPosRetired(id)||merchant.source&&merchant.source!=='pos'||merchant.payout_preference!=='KEEP_CRYPTO'||!merchant.settlement_enabled||merchant.kyc_status==='RESTRICTED'||merchant.supported_networks&&!merchant.supported_networks.includes(network as PosNetwork))throw Error('This merchant is not accepting this payment.')
 const recipient=merchant.network_wallets?.[network as PosNetwork]||(network==='solana'?merchant.solana_wallet_address:merchant.circle_smart_wallet_address)
 if(!recipient)throw Error('Merchant payment network is unavailable.')
 return {recipient,createdAt:merchant.created_at}
}
