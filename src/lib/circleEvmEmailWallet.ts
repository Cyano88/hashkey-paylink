import {supportsPocketUsdt} from '../pocket/lib/pocketUsdtAssets'
import { createCircleSdk } from './createCircleSdk'
import {notifyPocketKycRequirement} from '../pocket/lib/pocketKycAccess'
import { installCircleApprovalSurface } from './circleApprovalSurface'
import type { PaymentFeeQuote } from '../../api/payment-fee-quotes'
import { executeRecoverableCircleApproval } from './circleRecoverableApproval'
import { prepareEvmReplacement } from './circleEvmReplacement'
import { W3SSdk } from '@circle-fin/w3s-pw-web-sdk'
import { Capacitor } from '@capacitor/core'
import { takePocketPaymentApproval } from '../pocket/lib/pocketPaymentApproval'
import { parseUnits, type Address, type Hex } from 'viem'
import type { ChainKey } from './chains'
import { CHAIN_META } from './chains'
import {
  auditPocketProductionEvmWallets,
  POCKET_CANONICAL_EVM_REF_ID,
  type CircleEvmWalletRecord,
  type PocketProductionEvmTopology,
} from './circleEvmWalletTopology'

type CircleSdkError = {
  message: string
}

type CircleChallengeResult = {
  type: string
  status: string
  data?: {
    id?: string
    transaction?: Record<string, unknown>
    transactionId?: string
    txHash?: Hex
    transactionHash?: Hex
  }
}

type CircleEmailLoginResult = {
  userToken: string
  encryptionKey: string
  refreshToken?: string
}

type CircleEvmWallet = CircleEvmWalletRecord

export type CircleEvmEmailSession = {
  userToken: string
  encryptionKey: string
  refreshToken?: string
  deviceId?: string
  wallet: CircleEvmWallet
  chain: Exclude<ChainKey, 'solana'>
  appId?: string
  productionEvmTopology?: PocketProductionEvmTopology
  additionalWallets?: Partial<Record<'ethereum' | 'polygon', CircleEvmWallet>>
  arcMainnetWallet?: CircleEvmWallet
}

const APP_ID = import.meta.env.VITE_CIRCLE_USER_WALLET_APP_ID as string | undefined

const ENABLED = import.meta.env.VITE_CIRCLE_EVM_EMAIL_ENABLED !== 'false'
const CIRCLE_EMAIL_VERIFICATION_TIMEOUT_MS = 10 * 60 * 1000
const CIRCLE_DEVICE_ID_STORAGE_PREFIX = 'hashpaylink:circle-device-id:v1'
const POCKET_NATIVE_ORIGIN = 'https://pocket.hashpaylink.com'
let runtimeConfigPromise: Promise<{
  circle?: {
    userWalletAppId?: string
    arcUserWalletAppId?: string
    evmEmailEnabled?: boolean
  }
}> | null = null

const CHAIN_CONFIG = {
  base: { blockchain: 'BASE', label: 'Base' },
  arbitrum: { blockchain: 'ARB', label: 'Arbitrum' },
  arc: { blockchain: 'ARC', label: 'Arc' },
  ethereum: { blockchain: 'ETH', label: 'Ethereum' },
  polygon: { blockchain: 'MATIC', label: 'Polygon' },
} as const

function circleRuntimeUrl(path: string) {
  return Capacitor.isNativePlatform() ? `${POCKET_NATIVE_ORIGIN}${path}` : path
}

export function canUseCircleEvmEmailWallet(chain: ChainKey) {
  return ENABLED && chain !== 'solana'
}

function appIdForChain(chain: ChainKey) {
  return APP_ID
}

async function runtimePublicConfig() {
  if (!runtimeConfigPromise) {
    runtimeConfigPromise = fetch(circleRuntimeUrl('/api/public-config'), { cache: 'no-store' })
      .then(async res => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok || data?.ok === false) throw new Error('Public wallet config is unavailable.')
        return data
      })
      .catch(error => {
        runtimeConfigPromise = null
        throw error
      })
  }
  return runtimeConfigPromise
}

async function appIdForChainAsync(chain: ChainKey) {
  const baked = appIdForChain(chain)
  const config = await runtimePublicConfig().catch(() => null)
  const circle = config?.circle
  if (circle?.evmEmailEnabled === false) return ''
  if (chain === 'arc') return circle?.arcUserWalletAppId || circle?.userWalletAppId || baked || ''
  return circle?.userWalletAppId || baked || ''
}

function apiError(data: { error?: string; message?: string; code?: number | string; detail?: string }, status?: number, action?: unknown) {
  const step = typeof action === 'string' ? action : 'request'
  const msg = data.error ?? data.message ?? (status ? `Circle email wallet request failed with HTTP ${status}.` : 'Circle email wallet request failed.')
  if (data.code === 155106 || msg.toLowerCase().includes('already initialized')) return 'already_initialized'
  const parts = [`${msg} (${step})`]
  if (data.code) parts.push(`code ${data.code}`)
  if (status && status >= 400) parts.push(`HTTP ${status}`)
  if (data.detail && data.detail !== msg) parts.push(data.detail.slice(0, 120))
  return parts.join(' · ').slice(0, 220)
}

function sdkError(error?: unknown) {
  if (!error) return 'Circle wallet action did not complete.'
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  const message = (error as Partial<CircleSdkError>).message
  if (!message) {
    try {
      const body = JSON.stringify(error)
      return body && body !== '{}' ? body.slice(0, 160) : 'Circle wallet action did not complete.'
    } catch {
      return 'Circle wallet action did not complete.'
    }
  }
  const lower = message.toLowerCase()
  if (lower.includes('cancel') || lower.includes('user')) return 'Circle wallet confirmation was cancelled.'
  return message.slice(0, 160)
}

function readableError(err: unknown) {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    const json = JSON.stringify(err)
    return json && json !== '{}' ? json : 'Circle email wallet request failed.'
  } catch {
    return 'Circle email wallet request failed.'
  }
}

function emailVerificationError(err: unknown) {
  const message = readableError(err)
  const lower = message.toLowerCase()
  if (lower.includes('deviceid') || lower.includes('device id')) {
    return 'Smart wallet could not start. Refresh and try again.'
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed') ||
    lower.includes('unable to resolve host') ||
    lower.includes('no address associated') ||
    lower.includes('enotfound')
  ) {
    return 'Email verification could not reach Circle. Request a new code, disable VPN/ad blockers, and try again.'
  }
  if (lower.includes('expired') || lower.includes('invalid') || lower.includes('otp') || lower.includes('code')) {
    return 'Email verification code is invalid or expired. Request a new code and try again.'
  }
  return message
}

function closeCircleSdkModal() {
  const iframe = window.document.getElementById('sdkIframe')
  iframe?.parentNode?.removeChild(iframe)
}


function isCircleCloseMessage(data: unknown) {
  if (!data || typeof data !== 'object') return false
  const record = data as Record<string, unknown>
  if (record.onClose === true) return true
  return Object.values(record).some(value => {
    if (typeof value !== 'string') return false
    const lower = value.toLowerCase()
    return lower.includes('close') || lower.includes('cancel')
  })
}

function deviceIdError(err: unknown) {
  const message = readableError(err).toLowerCase()
  if (message.includes('cancel')) return 'Payment cancelled.'
  if (message.includes('security frame') || message.includes('third-party site data')) {
    return 'Circle Smart Wallet was blocked by browser privacy settings. Allow third-party site data for Circle, then try again.'
  }
  if (
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('deviceid') ||
    message.includes('device id')
  ) {
    return 'Circle Smart Wallet could not open. Refresh this page and try again.'
  }
  if (
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network error') ||
    message.includes('load failed') ||
    message.includes('unable to resolve host') ||
    message.includes('no address associated') ||
    message.includes('enotfound')
  ) {
    return 'Circle Smart Wallet could not connect. Check your network and try again.'
  }
  return 'Circle Smart Wallet could not open. Refresh this page and try again.'
}

function circleDeviceIdStorageKey(appId: string) {
  return `${CIRCLE_DEVICE_ID_STORAGE_PREFIX}:${appId}`
}

function readCachedCircleDeviceId(appId: string) {
  try {
    const deviceId = window.localStorage.getItem(circleDeviceIdStorageKey(appId))?.trim()
    return deviceId || null
  } catch {
    return null
  }
}

// Restore against the currently configured Circle app and this browser's
// registered device; reading this identity never opens OTP or creates a wallet.
export async function circleEvmEmailSessionIdentity(chain: Exclude<ChainKey, 'solana'>) {
  await runtimePublicConfig()
  const appId = await appIdForChainAsync(chain)
  return { appId, deviceId: appId ? readCachedCircleDeviceId(appId) : null }
}

function cacheCircleDeviceId(appId: string, deviceId: string) {
  try {
    window.localStorage.setItem(circleDeviceIdStorageKey(appId), deviceId)
  } catch {
    // Circle can still use the device ID for this session when storage is unavailable.
  }
}

function keepCircleDeviceFrameRunnable() {
  const iframe = window.document.getElementById('sdkIframe')
  if (!(iframe instanceof HTMLIFrameElement)) return () => undefined
  const previousStyle = iframe.getAttribute('style')
  const previousWidth = iframe.getAttribute('width')
  const previousHeight = iframe.getAttribute('height')
  const previousAriaHidden = iframe.getAttribute('aria-hidden')
  iframe.setAttribute('aria-hidden', 'true')
  Object.assign(iframe.style, {
    border: '0',
    display: 'block',
    height: '1px',
    left: '-10000px',
    opacity: '0',
    pointerEvents: 'none',
    position: 'fixed',
    top: '0',
    width: '1px',
    zIndex: '-1',
  })
  iframe.width = '1'
  iframe.height = '1'
  return () => {
    if (previousStyle === null) iframe.removeAttribute('style')
    else iframe.setAttribute('style', previousStyle)
    if (previousWidth === null) iframe.removeAttribute('width')
    else iframe.setAttribute('width', previousWidth)
    if (previousHeight === null) iframe.removeAttribute('height')
    else iframe.setAttribute('height', previousHeight)
    if (previousAriaHidden === null) iframe.removeAttribute('aria-hidden')
    else iframe.setAttribute('aria-hidden', previousAriaHidden)
  }
}

async function getCircleDeviceId(sdk: W3SSdk, appId: string) {
  // Always register through Circle; a cached ID is not proof of registration.
  let restoreDeviceFrame: () => void = () => undefined
  try {
    const pendingDeviceId = sdk.getDeviceId()
    restoreDeviceFrame = keepCircleDeviceFrameRunnable()
    const deviceId = (await withTimeout(pendingDeviceId, 15000,
      'Circle device registration timed out. Check your connection and try again.')).trim()
    if (!deviceId) throw Error('Circle returned an empty device ID.')
    cacheCircleDeviceId(appId, deviceId)
    return deviceId
  } catch {
    closeCircleSdkModal()
    throw Error('Circle could not register this device. Check your connection and try again.')
  } finally { restoreDeviceFrame() }
}

function isHexHash(value: unknown): value is Hex {
  return typeof value === 'string' && /^0x[a-fA-F0-9]{64}$/.test(value)
}

function findTxHash(value: unknown): Hex | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const direct = record.txHash ?? record.transactionHash ?? record.tx_hash
  if (isHexHash(direct)) return direct
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === 'object') {
      const found = findTxHash(nested)
      if (found) return found
    }
  }
  return null
}

function findTransactionId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const direct = record.transactionId ?? record.transactionID
  if (typeof direct === 'string' && direct) return direct
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === 'object') {
      const found = findTransactionId(nested)
      if (found) return found
    }
  }
  return null
}

function transactionState(value: unknown) {
  if (!value || typeof value !== 'object') return ''
  const record = value as Record<string, unknown>
  return String(record.state ?? record.status ?? '').toUpperCase()
}

function transactionFailureMessage(value: unknown) {
  if (!value || typeof value !== 'object') return 'Circle email wallet transaction failed.'
  const record = value as Record<string, unknown>
  const detail = [record.errorReason, record.errorDetails, record.errorCode]
    .map(item => String(item ?? '').replace(/\s+/g, ' ').trim())
    .find(Boolean)
  if (!detail) return 'Circle email wallet transaction failed.'
  if (/insufficient|not enough (?:funds|balance)|balance too low/i.test(detail)) {
    return 'Insufficient USDC in the selected Circle wallet.'
  }
  return `Circle transaction failed (${detail.slice(0, 160)}).`
}

async function circleWalletApi<T>(
  payload: Record<string, unknown>,
  options: { privyAccessToken?: string } = {},
): Promise<T> {
  const action = typeof payload.action === 'string' ? payload.action : 'request'
  const paymentAction = /^(execute|signPayment)/.test(action)
  const pocketClient = paymentAction && (Capacitor.isNativePlatform() || window.location.hostname === 'pocket.hashpaylink.com' || window.location.pathname.includes('/pocket'))
  const approval = paymentAction && action !== 'executeEvmBridge' ? takePocketPaymentApproval() : null
  const scope = typeof payload.chain === 'string'
    ? payload.chain
    : typeof payload.blockchain === 'string'
      ? payload.blockchain
      : ''
  const label = scope ? `${action}/${scope}` : action
  let res: Response
  try {
    res = await fetch(circleRuntimeUrl('/api/circle-solana-email'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.privyAccessToken ? { Authorization: `Bearer ${options.privyAccessToken}` } : {}),
        ...(pocketClient ? {
          'X-Pocket-Client': '1',
        } : {}),
        ...(approval ? { 'X-Pocket-Payment-Approval': approval.token, Authorization: approval.authorization } : {}),
      },
      body: JSON.stringify(payload),
      ...(/^(getTransaction|getChallenge|quoteEvmPayment|quoteEvmSend)$/.test(action) ? { signal: AbortSignal.timeout(12_000) } : {}),
    })
  } catch (err) {
    throw new Error(`Circle email wallet request could not reach Hash PayLink (${label}). ${readableError(err)}`)
  }
  const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string; code?: number | string; detail?: string; feeDetails?: unknown }
  if (!res.ok || data.ok === false) {
    // Preserve explicit rejection; a lost response remains uncertain.
    const submissionRejected = paymentAction && (
      [400, 401, 403, 404, 422, 429].includes(res.status)
      || (res.status === 409 && String(data.code) === 'PAYMENT_QUOTE_REQUIRED')
    )
    notifyPocketKycRequirement(data)
    throw Object.assign(new Error(data.code === 'INSUFFICIENT_PAYMENT_BALANCE' && data.error ? data.error : `Circle email wallet ${label} failed: ${apiError(data, res.status, action)}`), {
      status: res.status, code: data.code, submissionRejected, feeDetails: data.feeDetails,
    })
  }
  return data as T
}

export async function refreshCircleEvmEmailSession(
  session: CircleEvmEmailSession,
): Promise<CircleEvmEmailSession> {
  if (!session.refreshToken || !session.deviceId) {
    throw new Error('Circle email approval is required once to enable phone unlock.')
  }
  const refreshed = await circleWalletApi<CircleEmailLoginResult>({
    action: 'refreshEmailSession',
    chain: session.chain,
    userToken: session.userToken,
    refreshToken: session.refreshToken,
    deviceId: session.deviceId,
  })
  if (!refreshed.userToken || !refreshed.encryptionKey || !refreshed.refreshToken) {
    throw new Error('Circle did not return a refreshed wallet session.')
  }
  return {
    ...session,
    userToken: refreshed.userToken,
    encryptionKey: refreshed.encryptionKey,
    refreshToken: refreshed.refreshToken,
  }
}

function challengeCorrelationId(value: unknown) {
  if (!value || typeof value !== 'object') return null
  const ids = (value as Record<string, unknown>).correlationIds
  return Array.isArray(ids) && typeof ids[0] === 'string' && ids[0] ? ids[0] : null
}

function capturePocketViewport() {
  const scroller = document.querySelector<HTMLElement>('[data-pocket-scroller]')
  const scrollTop = scroller?.scrollTop ?? 0
  return () => {
    const restore = () => {
      const current = document.querySelector<HTMLElement>('[data-pocket-scroller]')
      if (current) current.scrollTop = scrollTop
    }
    window.requestAnimationFrame(restore)
    window.setTimeout(restore, 180)
  }
}

function executeChallenge(sdk: W3SSdk, challengeId: string) {
  const restorePocketViewport = capturePocketViewport()
  return executeRecoverableCircleApproval(sdk, challengeId, sdkError).finally(restorePocketViewport)
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      value => {
        window.clearTimeout(timer)
        resolve(value)
      },
      error => {
        window.clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function executeChallengeWithTimeout(sdk: W3SSdk, challengeId: string, message: string, timeoutMs=120_000) {
  return withTimeout(executeChallenge(sdk, challengeId), timeoutMs, message)
}

function authenticatedSdk(session: CircleEvmEmailSession) {
  if (session.chain === 'arc' && session.wallet.blockchain !== 'ARC') throw new Error('Reconnect this wallet on Arc mainnet.')
  const appId = session.appId ?? appIdForChain(session.chain)
  if (!appId) throw new Error('Circle email wallet is not configured.')
  const sdk = createCircleSdk({ appSettings: { appId } })
  applyHashPayLinkCircleUi(sdk)
  sdk.setAuthentication({ userToken: session.userToken, encryptionKey: session.encryptionKey })
  return sdk
}

function applyHashPayLinkCircleUi(sdk: W3SSdk, context?: {
  totalAmount?: string
  amount?: string
  asset?: string
  recipient?: string
  chainLabel?: string
  purpose?: 'bridge' | 'cash' | 'swap'
}) {
  const asset = context?.asset ?? 'USDC'
  const amount = context?.amount
  const chainLabel = context?.chainLabel ?? 'Base'
  const shortRecipient = context?.recipient
    ? `${context.recipient.slice(0, 6)}...${context.recipient.slice(-4)}`
    : undefined

  sdk.setThemeColor({
    backdrop: '#020617',
    backdropOpacity: 0.42,
    divider: '#E5E7EB',
    bg: '#FFFFFF',
    success: '#059669',
    error: '#DC2626',
    textMain: '#111827',
    textMain2: '#374151',
    textAuxiliary: '#6B7280',
    textAuxiliary2: '#9CA3AF',
    titleGradients: ['#111827', '#0071E3'],
  })

  sdk.setResources({
    dAppIcon: '/hash-logo.png',
    transactionTokenIcon: '/brand/circle-logo.jpeg',
  })

  sdk.setCustomLinks({
    learnMoreUrl: 'https://hashpaylink.com/docs',
  })

  sdk.setLocalizations({
    common: {
      continue: 'Continue',
      confirm: 'Confirm',
      sign: 'Approve',
    },
    socialEmailConfirm: {
      title: 'Hash PayLink',
      headline: 'Confirm your email to continue.',
    },
    emailOtp: {
      title: 'Enter Circle code',
      subtitle: 'Enter the code sent to your email.',
      resendHint: 'Code not working?',
      resend: 'Resend code',
    },
    transactionRequest: {
      title: context?.purpose === 'cash' ? 'Confirm top-up' : context?.purpose === 'swap' ? 'Confirm swap' : context?.purpose === 'bridge' ? 'Confirm bridge' : 'Confirm payment',
      subtitle: amount
        ? `${amount} ${asset} on ${chainLabel}`
        : `${asset} on ${chainLabel}`,
      fromLabel: 'Paying from',
      toLabel: 'Recipient',
      to: shortRecipient ? [shortRecipient] : undefined,
      totalLabel: 'Total',
      mainCurrency: amount ? { amount, symbol: asset } : undefined,
      total: context?.totalAmount ? [context.totalAmount + ' ' + asset] : undefined,
      rawTxDescription: 'Payment details',
      rawTx: 'Approve payment',
    },
    contractInteraction: {
      title: context?.purpose === 'cash' ? 'Confirm top-up' : context?.purpose === 'swap' ? 'Confirm swap' : context?.purpose === 'bridge' ? 'Confirm bridge' : 'Confirm payment',
      subtitle: amount
        ? `${amount} ${asset} on ${chainLabel}`
        : `${asset} on ${chainLabel}`,
      fromLabel: 'Smart wallet',
      contractAddressLabel: 'Payment contract',
      contractInfo: ['Hash PayLink'],
      totalLabel: 'Total',
      mainCurrency: amount ? { amount, symbol: asset } : undefined,
      total: context?.totalAmount ? [context.totalAmount + ' ' + asset] : undefined,
      dataDetails: {
        dataDetailsLabel: 'Authorization details',
        callData: {
          callDataLabel: 'Secure call data',
          data: 'Payment authorization',
        },
        abiInfo: {
          functionNameLabel: 'Action',
          functionName: context?.purpose === 'cash' ? 'Confirm top-up' : context?.purpose === 'swap' ? 'Confirm swap' : context?.purpose === 'bridge' ? `Bridge ${asset}` : `Send ${asset} payment`,
          parametersLabel: 'Payment details',
          parameters: [
            amount ? `Amount: ${amount} ${asset}` : `Asset: ${asset}`,
            `Network: ${chainLabel}`,
            ...(shortRecipient ? [`Recipient: ${shortRecipient}`] : []),
          ],
        },
      },
    },
    signatureRequest: {
      title: 'Approve payment',
      contractName: 'Hash PayLink',
      contractUrl: 'https://hashpaylink.com',
      subtitle: amount
        ? `${amount} ${asset} on ${chainLabel}`
        : `${asset} on ${chainLabel}`,
      descriptionLabel: 'Request',
      description: 'Approve payment.',
    },
  })
}

async function getWalletSnapshot(userToken: string, chain: Exclude<ChainKey, 'solana'>) {
  const data = await circleWalletApi<{ wallet?: CircleEvmWallet | null; wallets?: CircleEvmWallet[] }>({
    action: 'listWallets',
    userToken,
    chain,
  })
  return { wallet: data.wallet ?? null, wallets: data.wallets ?? [] }
}

async function ensureArcMainnetWallet(
  sdk: W3SSdk,
  userToken: string,
  encryptionKey: string,
  chain: 'arc',
) {
  sdk.setAuthentication({ userToken, encryptionKey })
  const config = CHAIN_CONFIG[chain]
  let wallet: CircleEvmWallet | null
  try {
    wallet = (await getWalletSnapshot(userToken, chain)).wallet
  } catch (err) {
    throw new Error(`${config.label} Circle wallet lookup failed. ${readableError(err)}`)
  }
  if (wallet) return { wallet }

  try {
    const init = await circleWalletApi<{ challengeId?: string }>({
      action: 'initializeUser',
      userToken,
      blockchain: config.blockchain,
      accountType: 'SCA',
    })
    if (init.challengeId) await executeChallenge(sdk, init.challengeId)
  } catch (err) {
    if (!readableError(err).includes('already_initialized')) throw err
  }

  try {
    wallet = (await getWalletSnapshot(userToken, chain)).wallet
  } catch (err) {
    throw new Error(`${config.label} Circle wallet lookup failed after initialization. ${readableError(err)}`)
  }
  if (wallet) return { wallet }

  let created: { challengeId?: string }
  try {
    created = await circleWalletApi<{ challengeId?: string }>({
      action: 'createWallet',
      userToken,
      blockchain: config.blockchain,
      accountType: 'SCA',
      name: `Hash PayLink ${config.label}`,
    })
  } catch (err) {
    throw new Error(`${config.label} Circle wallet creation failed. ${readableError(err)}`)
  }
  if (!created.challengeId) throw new Error('Circle did not return an EVM wallet challenge.')
  await executeChallenge(sdk, created.challengeId)

  try {
    wallet = (await getWalletSnapshot(userToken, chain)).wallet
  } catch (err) {
    throw new Error(`${config.label} Circle wallet lookup failed after creation. ${readableError(err)}`)
  }
  if (!wallet) throw new Error('Circle EVM smart wallet is not ready yet.')
  return { wallet }
}

async function ensureProductionEvmWallet(
  sdk: W3SSdk,
  userToken: string,
  encryptionKey: string,
  chain: 'base' | 'arbitrum',
) {
  sdk.setAuthentication({ userToken, encryptionKey })

  const readTopology = async () => {
    const snapshot = await getWalletSnapshot(userToken, chain)
    return auditPocketProductionEvmWallets(snapshot.wallets)
  }

  let topology: PocketProductionEvmTopology
  try {
    topology = await readTopology()
  } catch (err) {
    throw new Error(`${CHAIN_CONFIG[chain].label} Circle wallet lookup failed. ${readableError(err)}`)
  }

  const selected = () => topology.wallets[chain]
  if (selected()) return { wallet: selected()!, productionEvmTopology: topology }

  if (topology.status !== 'empty') {
    throw new Error('Your Pocket EVM wallets need address consolidation before this network can be opened.')
  }

  const { finishInitialCircleWalletSetup } = await import('./circleInitialWalletSetup')
  topology = await finishInitialCircleWalletSetup({
    read: readTopology,
    empty: snapshot => snapshot.status === 'empty',
    wait: () => new Promise(resolve => setTimeout(resolve, 1000)),
    initialize: async () => {
      try {
        const init = await circleWalletApi<{ challengeId?: string }>({
          action: 'initializeUnifiedEvmUser', userToken,
          accountType: 'SCA', refId: POCKET_CANONICAL_EVM_REF_ID,
        })
        if (init.challengeId) await executeChallenge(sdk, init.challengeId)
        return true
      } catch (err) {
        if (!readableError(err).includes('already_initialized')) throw err
        return false
      }
    },
    create: async () => {
      const created = await circleWalletApi<{ challengeId?: string }>({
        action: 'createUnifiedEvmWallets', userToken,
        accountType: 'SCA', refId: POCKET_CANONICAL_EVM_REF_ID,
      })
      if (!created.challengeId) throw new Error('Circle did not return a unified EVM wallet challenge.')
      await executeChallenge(sdk, created.challengeId)
    },
  })

  const wallet = topology.wallets[chain]
  if (topology.status !== 'unified' || !wallet || !topology.canonicalAddress) {
    throw new Error('Circle did not create a matching Base and Arbitrum smart-wallet address. No wallet link was changed.')
  }
  return { wallet, productionEvmTopology: topology }
}

export async function resumeCircleProductionEvmWallet(session: CircleEvmEmailSession, chain: 'base' | 'arbitrum'): Promise<CircleEvmEmailSession> {
  const sdk = authenticatedSdk(session)
  const snapshot = await getWalletSnapshot(session.userToken, chain)
  const topology = auditPocketProductionEvmWallets(snapshot.wallets)
  if (!topology.wallets[chain] && topology.status === 'single-network') {
    // Repair a partial first-time setup by adding only the absent network.
    // Never replace the existing wallet or move its balance.
    const peer = topology.wallets[chain === 'base' ? 'arbitrum' : 'base']!
    const created = await circleWalletApi<{ challengeId?: string; walletReady?: boolean }>({
      action: 'createWallet', userToken: session.userToken,
      blockchain: CHAIN_CONFIG[chain].blockchain, accountType: 'SCA',
      name: 'Pocket ' + CHAIN_CONFIG[chain].label, pocketSetupFor: peer.id,
    })
    if (created.challengeId) await executeChallenge(sdk, created.challengeId)
    else if (!created.walletReady) throw new Error('Circle did not finish wallet setup. Try again.')
  }
  const ensured = await ensureProductionEvmWallet(sdk, session.userToken, session.encryptionKey, chain)
  return { ...session, ...ensured, chain }
}

export async function resumeCircleAdditionalEvmWallet(session: CircleEvmEmailSession, chain: 'ethereum' | 'polygon', privyAccessToken: string, receivingSetup=false): Promise<CircleEvmEmailSession> {
  const read = () => circleWalletApi<{wallet?:CircleEvmWallet;challengeId?:string}>({action:'prepareAdditionalPocketWallet',userToken:session.userToken,chain,...(receivingSetup?{receivingSetup:true}:{})},{privyAccessToken})
  let result=await read()
  for (let step=0; !result.wallet && step<3; step++) {
    if (!result.challengeId) throw new Error('Circle did not finish '+CHAIN_CONFIG[chain].label+' wallet setup. Try again.')
    await executeChallenge(authenticatedSdk(session),result.challengeId)
    result=await read()
  }
  if (!result.wallet || result.wallet.blockchain!==CHAIN_CONFIG[chain].blockchain) throw new Error('The '+CHAIN_CONFIG[chain].label+' wallet is not ready yet.')
  return {...session,chain,wallet:result.wallet,additionalWallets:{...session.additionalWallets,[chain]:result.wallet}}
}

export async function resumeCircleArcMainnetWallet(session: CircleEvmEmailSession): Promise<CircleEvmEmailSession> {
  if (session.chain === 'arc' && session.wallet.blockchain !== 'ARC') throw new Error('Reconnect your wallet on Arc mainnet.')
  const sdk = authenticatedSdk(session)
  const { wallet } = await ensureArcMainnetWallet(sdk, session.userToken, session.encryptionKey, 'arc')
  return { ...session, chain: 'arc', wallet, arcMainnetWallet: wallet }
}

export type CircleEvmEmailConnectOptions = {
  /** Reopen an already-linked wallet without running first-time topology setup. */
  expectedWallet?: CircleEvmWallet
  getAccessToken?: () => Promise<string | null>
  onSession?: (session: CircleEvmEmailSession) => void | Promise<void>
}

export async function connectCircleEvmEmailWallet(
  email: string,
  chain: ChainKey,
  options: CircleEvmEmailConnectOptions = {},
): Promise<CircleEvmEmailSession> {
  if (chain !== 'base' && chain !== 'arbitrum' && chain !== 'arc') throw new Error('Circle email wallet is not enabled for this chain.')
  const appId = await appIdForChainAsync(chain)
  if (!appId) throw new Error('Circle email wallet is not configured.')
  const sdk = createCircleSdk({ appSettings: { appId } })
  applyHashPayLinkCircleUi(sdk, {
    asset: CHAIN_META[chain].asset,
    chainLabel: CHAIN_META[chain].label,
  })
  let deviceId: string
  try {
    deviceId = await getCircleDeviceId(sdk, appId)
  } catch (err) {
    throw new Error(deviceIdError(err))
  }
  let otp: {
    deviceToken: string
    deviceEncryptionKey: string
    otpToken: string
  }
  try {
    otp = await circleWalletApi<{
      deviceToken: string
      deviceEncryptionKey: string
      otpToken: string
    }>({
      action: 'requestEmailOtp',
      chain,
      deviceId,
      email,
    })
  } catch (err) {
    throw new Error(emailVerificationError(err))
  }
  let currentOtp = otp
  const restorePocketViewport = capturePocketViewport()

  let removeCircleOtpCancel: () => void = () => undefined
  let removeLoginListener = () => {}
  const login = await withTimeout(new Promise<CircleEmailLoginResult>((resolve, reject) => {
    const cancelLogin = () => {
      window.removeEventListener('message', handleClose)
      closeCircleSdkModal()
      removeCircleOtpCancel()
      restorePocketViewport()
      reject(new Error('Payment cancelled.'))
    }
    const handleClose = (event: MessageEvent) => {
      const frame = document.getElementById('sdkIframe') as HTMLIFrameElement | null
      if (event.origin === 'https://pw-auth.circle.com' && event.source === frame?.contentWindow && event.data?.onClose) cancelLogin()
    }
    const onLoginComplete = (error?: unknown, result?: CircleEmailLoginResult) => {
      window.removeEventListener('message', handleClose)
      removeCircleOtpCancel()
      restorePocketViewport()
      if (error) {
        closeCircleSdkModal()
        reject(new Error(emailVerificationError(error)))
        return
      }
      if (!result?.userToken || !result.encryptionKey) {
        closeCircleSdkModal()
        reject(new Error('Circle email verification did not return a wallet session. Request a new code and try again.'))
        return
      }
      resolve(result)
    }
    const refreshOtpConfig = () => {
      sdk.updateConfigs({
        appSettings: { appId },
        loginConfigs: {
          deviceToken: currentOtp.deviceToken,
          deviceEncryptionKey: currentOtp.deviceEncryptionKey,
          otpToken: currentOtp.otpToken,
        },
      }, onLoginComplete)
    }
    window.addEventListener('message', handleClose)
    removeLoginListener = () => window.removeEventListener('message', handleClose)
    sdk.setOnResendOtpEmail(() => {
      void circleWalletApi<typeof currentOtp>({
        action: 'requestEmailOtp',
        chain,
        deviceId,
        email,
      }).then(nextOtp => {
        currentOtp = nextOtp
        refreshOtpConfig()
      }).catch(err => {
        closeCircleSdkModal()
        window.removeEventListener('message', handleClose)
        removeCircleOtpCancel()
        reject(new Error(emailVerificationError(err)))
      })
    })
    removeCircleOtpCancel = installCircleApprovalSurface(cancelLogin, 'Cancel Circle sign in')
    refreshOtpConfig()
    try {
      sdk.verifyOtp()
    } catch (err) {
      closeCircleSdkModal()
      removeCircleOtpCancel()
      reject(new Error(emailVerificationError(err)))
    }
  }), CIRCLE_EMAIL_VERIFICATION_TIMEOUT_MS, 'Code expired. Request a new code.')
    .finally(() => { removeCircleOtpCancel(); removeLoginListener(); closeCircleSdkModal(); restorePocketViewport() })

  if (options.expectedWallet) {
    if (chain !== 'base' || !options.getAccessToken) throw new Error('The linked Circle wallet could not be restored.')
    const pending: CircleEvmEmailSession = {
      userToken: login.userToken,
      encryptionKey: login.encryptionKey,
      refreshToken: login.refreshToken,
      deviceId,
      wallet: options.expectedWallet,
      chain,
      appId,
    }
    // Persist immediately after OTP so a transient restore failure can resume
    // against this same linked wallet without asking the user for another code.
    await options.onSession?.(pending)
    const accessToken = await options.getAccessToken()
    if (!accessToken) throw new Error('Your Pocket sign-in expired. Sign in again to continue.')
    const restored = await restoreBrowserCheckoutWallet(pending, accessToken, chain)
    if (restored.wallet.id !== options.expectedWallet.id
      || restored.wallet.blockchain !== options.expectedWallet.blockchain
      || restored.wallet.address.toLowerCase() !== options.expectedWallet.address.toLowerCase()) {
      throw new Error('The restored Circle wallet does not match your linked Pocket wallet.')
    }
    return restored
  }

  const ensured: { wallet: CircleEvmWallet; productionEvmTopology?: PocketProductionEvmTopology } = chain === 'arc'
    ? await ensureArcMainnetWallet(sdk, login.userToken, login.encryptionKey, chain)
    : await ensureProductionEvmWallet(sdk, login.userToken, login.encryptionKey, chain)
  return {
    userToken: login.userToken,
    encryptionKey: login.encryptionKey,
    refreshToken: login.refreshToken,
    deviceId,
    wallet: ensured.wallet,
    chain,
    appId,
    ...('productionEvmTopology' in ensured ? { productionEvmTopology: ensured.productionEvmTopology } : {}),
  }
}

async function confirmedCircleTransfer(session: CircleEvmEmailSession, transaction: { state?: string; status?: string; [key: string]: unknown }, hash: Hex) {
  const state = transactionState(transaction)
  if (state === 'CONFIRMED' || state === 'COMPLETE') return true
  const { EVM_CLIENTS } = await import('./router')
  const receipt = await EVM_CLIENTS[session.chain].getTransactionReceipt({ hash }).catch(() => null)
  if (receipt?.status === 'reverted') throw Object.assign(new Error('Withdrawal transaction reverted on-chain.'), { txHash: hash, terminalFailure: true })
  return receipt?.status === 'success'
}

async function pollTransactionHash(session: CircleEvmEmailSession, transactionId: string, timeoutMs = 180_000, confirmedOnly = false) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await circleWalletApi<{
      transaction?: {
        txHash?: Hex
        transactionHash?: Hex
        state?: string
        status?: string
        errorReason?: string
        errorDetails?: string
        errorCode?: string
      }
    }>({
      action: 'getTransaction',
      userToken: session.userToken,
      transactionId,
      chain: session.chain,
    })
    const txHash = findTxHash(data.transaction)
    const state = transactionState(data.transaction)
    if (state.includes('CANCEL')) throw Object.assign(new Error('Circle wallet confirmation was cancelled.'), { terminalFailure: true })
    if (state.includes('FAILED') || state === 'DENIED') throw Object.assign(new Error(transactionFailureMessage(data.transaction)), { txHash, terminalFailure: true })
    if (txHash && (!confirmedOnly || await confirmedCircleTransfer(session, data.transaction!, txHash))) return txHash
    await new Promise(resolve => setTimeout(resolve, 2_500))
  }
  return null
}

export type CirclePaymentFeeQuote = { quote: PaymentFeeQuote; token: string }
export async function readCirclePaymentFeeQuote(params: { checkoutId?:string; session: CircleEvmEmailSession; recipient: string; amount: string; asset?: 'USDC' | 'USDT'; feeMode?: 'gross' | 'net'; feeBps?: number; payoutIntentId?: string; purpose?: 'payment' | 'wallet-send' }): Promise<CirclePaymentFeeQuote> {
  return circleWalletApi<CirclePaymentFeeQuote>({ checkoutId:params.checkoutId, action: params.purpose === 'wallet-send' ? 'quoteEvmSend' : 'quoteEvmPayment', asset: params.asset ?? 'USDC', userToken: params.session.userToken, walletId: params.session.wallet.id, walletAddress: params.session.wallet.address, chain: params.session.chain, recipient: params.recipient, totalUnits: parseUnits(params.amount, 6).toString(), feeMode: params.feeMode ?? 'gross', feeBps: params.feeBps, payoutIntentId: params.payoutIntentId })
}

export async function sendCircleEvmEmailPayment(params: {
  checkoutId?:string
  session: CircleEvmEmailSession
  recipient: Address
  amount: string
  asset?: 'USDC' | 'USDT'
  feeMode?: 'net' | 'gross'
  feeBps?: number
  feeQuoteToken: string
  payoutIntentId?: string
  privyAccessToken?: string
}) {
  if (params.asset === 'USDT' && !supportsPocketUsdt(params.session.chain)) throw Error('USDT is not supported on this network.')
  const sdk = authenticatedSdk(params.session)
  applyHashPayLinkCircleUi(sdk, {
    amount: params.amount,
    asset: params.asset ?? 'USDC',
    recipient: params.recipient,
    chainLabel: CHAIN_META[params.session.chain].label,
  })
  const totalUnits = parseUnits(params.amount || '0', CHAIN_META[params.session.chain].decimals)
  const challenge = await circleWalletApi<{
    approval?: { amount: string; total: string; asset: string }
    challengeId?: string
    id?: string
    transactionId?: string
    transaction?: Record<string, unknown>
  }>({
    action: 'executeEvmPayment',
    checkoutId:params.checkoutId,
    asset: params.asset ?? 'USDC',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    chain: params.session.chain,
    recipient: params.recipient,
    totalUnits: totalUnits.toString(),
    idempotencyKey: crypto.randomUUID(),
    feeMode: params.feeMode ?? 'net',
    feeBps: params.feeBps,
    feeQuoteToken: params.feeQuoteToken,
    payoutIntentId: params.payoutIntentId,
  }, { privyAccessToken: params.privyAccessToken })
  if ((challenge.approval?.asset ?? 'USDC') !== (params.asset ?? 'USDC')) throw Error('The payment approval asset does not match.')
  if (!challenge.challengeId) throw new Error('Circle did not return an EVM payment challenge.')
  applyHashPayLinkCircleUi(sdk, { amount: challenge.approval?.amount ?? params.amount, totalAmount: challenge.approval?.total ?? (!params.feeQuoteToken ? params.amount : undefined), asset: params.asset ?? 'USDC', recipient: params.recipient, chainLabel: CHAIN_META[params.session.chain].label })
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet confirmation did not finish. If you approved it, use Check Payment Status in a moment.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result) ?? findTransactionId(challenge)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId, 3_500)
    if (hash) return hash
  }
  throw new Error('Circle accepted the payment, but the transaction hash is not available yet. Use Check Payment Status in a moment.')
}

export async function executeCircleEvmEmailChallenge(params: {
  session: CircleEvmEmailSession
  challengeId: string
  pendingMessage?: string
  timeoutMs?:number
  approval?: { asset: string; amount: string; totalAmount?: string; purpose?: 'bridge' | 'cash' | 'swap' }
}) {
  const challengeId = String(params.challengeId ?? '').trim()
  if (!challengeId || challengeId.length > 256) throw new Error('Circle wallet challenge is invalid.')
  const sdk = authenticatedSdk(params.session)
  applyHashPayLinkCircleUi(sdk, {
    ...params.approval,
    asset: params.approval?.asset ?? CHAIN_META[params.session.chain].asset,
    chainLabel: CHAIN_META[params.session.chain].label,
  })
  const result = await executeChallengeWithTimeout(
    sdk,
    challengeId,
    params.pendingMessage
      ?? 'Circle wallet confirmation did not finish. If you approved it, check the agreement status before trying again.',
    params.timeoutMs,
  )
  const txHash = findTxHash(result)
  if (txHash) return { transactionHash: txHash, transactionId: findTransactionId(result) }
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId, 5_000).catch(() => null)
    return { transactionHash: hash, transactionId }
  }
  return { transactionHash: null, transactionId: null }
}

export async function sendCircleEvmEmailWithdraw(params: {
  session: CircleEvmEmailSession
  recipient: Address
  feeQuoteToken?: string
  amount: string
  asset?: 'USDC' | 'USDT'
  idempotencyKey: string
  onChallenge?: (value: { challengeId: string; transactionId: string }) => void
  onConfirmed?: (hash: Hex) => void
  onAccepted?: (value: { challengeId: string; transactionId: string }) => void
}) {
  if (params.asset === 'USDT' && !supportsPocketUsdt(params.session.chain)) throw Error('USDT is not supported on this network.')
  const sdk = authenticatedSdk(params.session)
  applyHashPayLinkCircleUi(sdk, {
    amount: params.amount,
    asset: params.asset || CHAIN_META[params.session.chain].asset,
    recipient: params.recipient,
    chainLabel: CHAIN_META[params.session.chain].label,
  })
  const totalUnits = parseUnits(params.amount || '0', CHAIN_META[params.session.chain].decimals)
  const challenge = await circleWalletApi<{
    approval?: { amount: string; total: string; asset: string }
    challengeId?: string
    id?: string
    transactionId?: string
    transaction?: Record<string, unknown>
  }>({
    action: params.feeQuoteToken ? 'executeEvmSend' : 'executeEvmWithdraw',
    feeQuoteToken: params.feeQuoteToken,
    feeMode: 'gross',
    asset: params.asset || 'USDC',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    chain: params.session.chain,
    recipient: params.recipient,
    totalUnits: totalUnits.toString(),
    idempotencyKey: params.idempotencyKey,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a withdraw challenge.')
  if (params.asset === 'USDT' && challenge.approval?.asset !== 'USDT') throw new Error('The withdrawal approval does not match USDT.')
  applyHashPayLinkCircleUi(sdk, { amount: challenge.approval?.amount ?? params.amount, totalAmount: challenge.approval?.total ?? (!params.feeQuoteToken ? params.amount : undefined), asset: params.asset || CHAIN_META[params.session.chain].asset, recipient: params.recipient, chainLabel: CHAIN_META[params.session.chain].label })
  params.onChallenge?.({ challengeId: challenge.challengeId, transactionId: findTransactionId(challenge) ?? '' })
  let observedTransactionId = findTransactionId(challenge) ?? ''
  let confirmedHash: Hex | null = null
  const restoreViewport = capturePocketViewport()
  const result = await executeRecoverableCircleApproval(sdk, challenge.challengeId, sdkError, undefined, 120_000, async () => {
    if (!observedTransactionId) {
      const detail = await circleWalletApi<{ challenge?: Record<string, unknown> }>({ action: 'getChallenge', userToken: params.session.userToken, chain: params.session.chain, challengeId: challenge.challengeId })
      observedTransactionId = challengeCorrelationId(detail.challenge) ?? ''
    }
    if (!observedTransactionId) return false
    const detail = await circleWalletApi<{ transaction?: Record<string, unknown> }>({ action: 'getTransaction', userToken: params.session.userToken, chain: params.session.chain, transactionId: observedTransactionId })
    const hash = findTxHash(detail.transaction)
    if (!hash || !detail.transaction || ['FAILED','DENIED','CANCELLED'].includes(transactionState(detail.transaction))) return false
    if (!await confirmedCircleTransfer(params.session, detail.transaction, hash)) return false
    confirmedHash = hash
    return true
  }).finally(restoreViewport)
  if (confirmedHash) {
    params.onAccepted?.({ challengeId: challenge.challengeId, transactionId: observedTransactionId })
    params.onConfirmed?.(confirmedHash)
    return confirmedHash
  }
  params.onAccepted?.({
    challengeId: challenge.challengeId,
    transactionId: findTransactionId(result) ?? findTransactionId(challenge) ?? '',
  })
  const txHash = findTxHash(result)
  if (txHash) return txHash
  let transactionId = findTransactionId(result) ?? findTransactionId(challenge)
  params.onChallenge?.({ challengeId: challenge.challengeId, transactionId: transactionId ?? '' })
  if (!transactionId) {
    try {
      transactionId = await pollChallengeTransactionId(params.session, challenge.challengeId, 5_000)
    } catch (reason) {
      if (/could not reach Hash PayLink \(getChallenge\/|failed to fetch|network/i.test(readableError(reason))) return null
      throw reason
    }
  }
  if (transactionId) {
    try {
      const hash = await pollTransactionHash(params.session, transactionId, 5_000)
      if (hash) return hash
    } catch (reason) {
      // Once Circle has accepted the signed challenge, a lookup outage is not
      // a payment failure. The transfer may already be on-chain, so return the
      // submitted state and never invite a duplicate retry.
      if (/could not reach Hash PayLink \(getTransaction\/|failed to fetch|network/i.test(readableError(reason))) return null
      throw reason
    }
  }
  return null
}

// Only explicit user retries may reopen an unsigned challenge. Background
// reconciliation remains read-only, and an accepted challenge is never resubmitted.
export async function resumeCircleEvmEmailWithdraw(params: {
  session: CircleEvmEmailSession
  challengeId: string
  transactionId?: string
  timeoutMs?: number
}) {
  const detail = await circleWalletApi<{ challenge?: Record<string, unknown> }>({
    action: 'getChallenge', userToken: params.session.userToken,
    chain: params.session.chain, challengeId: params.challengeId,
  })
  if (!detail.challenge) throw new Error('Could not check the saved approval. Please try again.')
  const state = transactionState(detail.challenge)
  if (['FAILED', 'EXPIRED', 'CANCELLED', 'CANCELED'].includes(state)) {
    throw Object.assign(new Error('The previous approval expired or was cancelled. Review your transfer again.'), { terminalFailure: true })
  }
  if (state === 'PENDING') {
    // Use the existing immutable challenge and Circle's own decoded amounts.
    // A newly fetched fee quote must not relabel this earlier authorization.
    await executeChallenge(authenticatedSdk(params.session), params.challengeId)
  }
  return reconcileCircleEvmEmailWithdraw({ ...params, transactionId: challengeCorrelationId(detail.challenge) ?? params.transactionId })
}

export async function reconcileCircleEvmEmailWithdraw(params: {
  session: CircleEvmEmailSession
  challengeId: string
  transactionId?: string
  timeoutMs?: number
}) {
  const startedAt = Date.now()
  const timeoutMs = Math.max(2_500, params.timeoutMs ?? 180_000)
  const transactionId = params.transactionId?.trim() || await pollChallengeTransactionId(
    params.session,
    params.challengeId,
    Math.min(30_000, timeoutMs),
  )
  if (!transactionId) return { state: 'submitted' as const, txHash: null, transactionId: '' }
  const remaining = Math.max(2_500, timeoutMs - (Date.now() - startedAt))
  const txHash = await pollTransactionHash(params.session, transactionId, remaining, true)
  return txHash
    ? { state: 'confirmed' as const, txHash, transactionId }
    : { state: 'submitted' as const, txHash: null, transactionId }
}

async function pollChallengeTransactionId(session: CircleEvmEmailSession, challengeId: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await circleWalletApi<{ challenge?: Record<string, unknown> }>({
      action: 'getChallenge',
      userToken: session.userToken,
      challengeId,
      chain: session.chain,
    })
    const transactionId = challengeCorrelationId(data.challenge)
    if (transactionId) return transactionId
    const state = transactionState(data.challenge)
    if (state.includes('FAILED') || state.includes('EXPIRED') || state.includes('CANCEL')) {
      throw Object.assign(new Error('Circle confirmation did not produce a transaction.'), { terminalFailure: true })
    }
    await new Promise(resolve => setTimeout(resolve, 1_500))
  }
  return null
}

export async function readCircleEvmBridgeChallenge(session: CircleEvmEmailSession, challengeId: string) {
  const data = await circleWalletApi<{ challenge?: Record<string, unknown> }>({ action: 'getChallenge', userToken: session.userToken, challengeId, chain: session.chain })
  const challenge = data.challenge
  const state = transactionState(challenge)
  const transactionId = challengeCorrelationId(challenge)
  const failedWithoutTransaction = Boolean(challenge && !transactionId && ['FAILED', 'EXPIRED', 'CANCELLED', 'CANCELED'].includes(state))
  if (!transactionId) return { failedWithoutTransaction, sourceFailed: false, awaitingApproval:!!challenge&&state==='PENDING'&&!failedWithoutTransaction }
  const result = await circleWalletApi<{ transaction?: Record<string, unknown> }>({ action: 'getTransaction', userToken: session.userToken, transactionId, chain: session.chain })
  const transaction = result.transaction
  const sourceFailed = Boolean(transaction && transaction.walletId === session.wallet.id && transaction.blockchain === session.wallet.blockchain && transactionState(transaction) === 'FAILED')
  return { failedWithoutTransaction, sourceFailed, transactionId, txHash: findTxHash(transaction) }
}

export async function bridgeCircleEvmEmailWallet(params: {
  purpose?: 'cash'
  onBeforeChallenge?: () => void
  onReservation?: (state: CircleEvmBridgeReservation) => void
  quoteToken?: string
  maxTotalUnits?: bigint
  privyAccessToken?: string
  idempotencyKey?: string
  onChallenge?: (challengeId: string) => void
  session: CircleEvmEmailSession
  destination: 'base' | 'arbitrum' | 'arc' | 'solana' | 'ethereum' | 'polygon'
  destinationAddress: string
  amount: string
}) {
  let quoteToken=params.quoteToken
  if(!quoteToken && params.maxTotalUnits!==undefined && params.privyAccessToken){
    const {readPocketBridgeQuote}=await import('../pocket/api/pocketBridgeClient')
    const fresh=await readPocketBridgeQuote({accessToken:params.privyAccessToken,circleUserToken:params.session.userToken,source:params.session.chain,destination:params.destination,amount:params.amount})
    if((params.destination==='solana'?fresh.destinationAddress!==params.destinationAddress:fresh.destinationAddress.toLowerCase()!==params.destinationAddress.toLowerCase())||parseUnits(fresh.total,6)>params.maxTotalUnits)throw Error('Bridge fee changed. Review the updated quote.')
    quoteToken=fresh.quoteToken
  }
  if(!quoteToken)throw Error('Review a bridge quote before continuing.')
  if(!params.idempotencyKey)throw Error('Save the bridge attempt before submitting.')
  const sdk = authenticatedSdk(params.session)
  applyHashPayLinkCircleUi(sdk, {
    amount: params.amount,
    asset: 'USDC',
    recipient: params.destinationAddress,
    chainLabel: `${CHAIN_META[params.session.chain].label} to ${params.destination === 'solana' ? 'Solana' : CHAIN_META[params.destination].label}`,
  })
  const amountUnits = parseUnits(params.amount || '0', 6)
  params.onBeforeChallenge?.()
  const challenge = await circleWalletApi<{
    challengeId?: string
    id?: string
    transactionId?: string
    transaction?: Record<string, unknown>
  }>({
    action: 'executeEvmBridge',
    reservationVersion:'1',
    quoteToken,
    idempotencyKey: params.idempotencyKey,
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    chain: params.session.chain,
    destination: params.destination,
    destinationAddress: params.destinationAddress,
    amountUnits: amountUnits.toString(),
  }, { privyAccessToken: params.privyAccessToken })
  const managed=challenge as typeof challenge & {managed?:boolean;status?:string}
  if(managed.managed)params.onReservation?.({managed:true,status:managed.status,challengeId:challenge.challengeId,reservationReleased:false})
  if (!challenge.challengeId) throw new Error('Circle did not return a bridge confirmation challenge.')
  params.onChallenge?.(challenge.challengeId)
  const verifiedHash=async(hash:Hex)=>{
    if(!managed.managed)return hash
    if(!params.privyAccessToken)throw Error('Sign in again to recover this bridge.')
    const state=await readCircleEvmBridgeReservation(params.session,params.idempotencyKey!,params.privyAccessToken)
    if(state.managed&&state.txHash?.toLowerCase()===hash.toLowerCase())return state.txHash as Hex
    throw Error('Your bridge is saved. Its transaction is still being verified in Activity.')
  }
  if(managed.managed&&['completed','failed','not_submitted','cancelled'].includes(managed.status||''))throw Error('This bridge attempt has ended. Check Activity before starting another.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle bridge confirmation did not finish. If you approved it, review Activity in a moment.',
  )
  const txHash = findTxHash(result)
  if (txHash) return verifiedHash(txHash)
  const transactionId = findTransactionId(result) ?? findTransactionId(challenge) ?? await pollChallengeTransactionId(params.session, challenge.challengeId, 5_000)
    .catch(reason => { if (reason?.terminalFailure) throw reason; return null })
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId, 5_000).catch(reason => { if (reason?.terminalFailure) throw reason; return null })
    if (hash) return verifiedHash(hash)
  }
  throw new Error('Your bridge status is being checked. You can follow it in Activity.')
}

function findSignature(value: unknown): Hex | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const direct = record.signature ?? record.sig
  if (typeof direct === 'string' && /^0x[a-fA-F0-9]+$/.test(direct)) return direct as Hex
  for (const nested of Object.values(record)) {
    if (nested && typeof nested === 'object') {
      const found = findSignature(nested)
      if (found) return found
    }
  }
  return null
}

export type CircleEvmTypedData = {
  domain: Record<string, unknown>
  types: Record<string, { name: string; type: string }[]>
  primaryType: string
  message: Record<string, unknown>
}

function withEip712DomainTypes(data: CircleEvmTypedData) {
  if (data.types.EIP712Domain) return data
  return {
    ...data,
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      ...data.types,
    },
  }
}

function stringifyTypedData(data: CircleEvmTypedData) {
  return JSON.stringify(withEip712DomainTypes(data), (_key, value) => {
    if (typeof value === 'bigint') return value.toString()
    return value
  })
}

export async function signCircleEvmEmailTypedData(params: {
  session: CircleEvmEmailSession
  data: CircleEvmTypedData
  memo?: string
}) {
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'signTypedData',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    chain: params.session.chain,
    data: stringifyTypedData(params.data),
    memo: params.memo ?? 'Sign Hash PayLink typed data',
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a typed-data signing challenge.')
  const result = await executeChallenge(sdk, challenge.challengeId)
  const signature = findSignature(result)
  if (!signature) throw new Error('Circle did not return a usable EVM signature.')
  return signature
}

export async function sendCircleArcStream(params: {
  session: CircleEvmEmailSession
  factoryAddress: Address
  recipient: Address
  amountUnits: string
  startTime: string
  endTime: string
  salt: Hex
  predictedVault: Address
}) {
  if (params.session.chain !== 'arc') throw new Error('Arc Hash PayLink requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'executeArcStream',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    factoryAddress: params.factoryAddress,
    recipient: params.recipient,
    amountUnits: params.amountUnits,
    startTime: params.startTime,
    endTime: params.endTime,
    salt: params.salt,
    predictedVault: params.predictedVault,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return an Arc stream challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet confirmation did not finish. If you approved it, refresh this Hash PayLink link in a minute and check whether the stream deployed on Arc.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function sendCircleArcCheckpointVault(params: {
  session: CircleEvmEmailSession
  factoryAddress: Address
  recipient: Address
  amountUnits: string
  contentId: Hex
  salt: Hex
  predictedVault: Address
}) {
  if (params.session.chain !== 'arc') throw new Error('Arc checkpoint escrow requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'executeArcCheckpointVault',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    factoryAddress: params.factoryAddress,
    recipient: params.recipient,
    amountUnits: params.amountUnits,
    contentId: params.contentId,
    salt: params.salt,
    predictedVault: params.predictedVault,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a checkpoint escrow challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet confirmation did not finish. If you approved it, refresh this Hash PayLink link in a minute and check the checkpoint escrow again.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function sendCircleArcCheckpointRefund(params: {
  session: CircleEvmEmailSession
  vaultAddress: Address
}) {
  if (params.session.chain !== 'arc') throw new Error('Arc checkpoint refund requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'executeArcCheckpointRefund',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    vaultAddress: params.vaultAddress,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a checkpoint refund challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet refund confirmation did not finish. If you approved it, refresh this Hash PayLink link in a minute and check the checkpoint escrow again.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function sendCircleArcArenaJoin(params: {
  session: CircleEvmEmailSession
  escrowAddress: Address
  entryUnits: string
}) {
  if (params.session.chain !== 'arc') throw new Error('Hash PayLink Arena requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'executeArcArenaJoin',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    escrowAddress: params.escrowAddress,
    entryUnits: params.entryUnits,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return an Arena deposit challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet confirmation did not finish. If you approved it, refresh this Arena room in a moment and check your seat.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function sendCircleArcArenaRefund(params: {
  session: CircleEvmEmailSession
  escrowAddress: Address
}) {
  if (params.session.chain !== 'arc') throw new Error('Hash PayLink Arena refunds require an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'executeArcArenaRefund',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    escrowAddress: params.escrowAddress,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return an Arena refund challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet confirmation did not finish. If you approved it, refresh this Arena room in a moment and check your refund.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function deployCircleEvmEmailWallet(params: {
  session: CircleEvmEmailSession
}) {
  const sdk = authenticatedSdk(params.session)
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'deployEvmWallet',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    chain: params.session.chain,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a wallet activation challenge.')
  const result = await executeChallengeWithTimeout(
    sdk,
    challenge.challengeId,
    'Circle Smart Wallet activation did not finish. If you approved it, wait a moment and try creating the link again.',
  )
  const txHash = findTxHash(result)
  if (txHash) return txHash
  const transactionId = findTransactionId(result)
  if (transactionId) {
    const hash = await pollTransactionHash(params.session, transactionId).catch(() => null)
    if (hash) return hash
  }
  return null
}

export async function signCircleArcStreamClaim(params: {
  session: CircleEvmEmailSession
  vaultAddress: Address
  amountUnits: string
  nonce: string
  deadline: string
}) {
  if (params.session.chain !== 'arc') throw new Error('Arc Hash PayLink claim requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const typedData = {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      Claim: [
        { name: 'recipient', type: 'address' },
        { name: 'amount', type: 'uint256' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'Claim',
    domain: {
      name: 'StreamVault',
      version: '1',
      chainId: 5042,
      verifyingContract: params.vaultAddress,
    },
    message: {
      recipient: params.session.wallet.address,
      amount: params.amountUnits,
      nonce: params.nonce,
      deadline: params.deadline,
    },
  }
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'signTypedData',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    chain: params.session.chain,
    data: JSON.stringify(typedData),
    memo: 'Claim Arc Hash PayLink USDC',
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a typed-data signing challenge.')
  const result = await executeChallenge(sdk, challenge.challengeId)
  const signature = findSignature(result)
  if (!signature) {
    throw new Error('Circle did not return a usable EVM signature for this claim.')
  }
  return signature
}

export async function signCircleArcStreamCancel(params: {
  session: CircleEvmEmailSession
  vaultAddress: Address
  nonce: string
  deadline: string
}) {
  if (params.session.chain !== 'arc') throw new Error('Arc Hash PayLink cancellation requires an Arc Circle smart wallet.')
  const sdk = authenticatedSdk(params.session)
  const typedData = {
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      Cancel: [
        { name: 'sender', type: 'address' },
        { name: 'nonce', type: 'uint256' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    primaryType: 'Cancel',
    domain: {
      name: 'StreamVault',
      version: '1',
      chainId: 5042,
      verifyingContract: params.vaultAddress,
    },
    message: {
      sender: params.session.wallet.address,
      nonce: params.nonce,
      deadline: params.deadline,
    },
  }
  const challenge = await circleWalletApi<{ challengeId?: string }>({
    action: 'signTypedData',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    chain: params.session.chain,
    data: JSON.stringify(typedData),
    memo: 'End Arc Hash PayLink stream',
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a typed-data signing challenge.')
  const result = await executeChallenge(sdk, challenge.challengeId)
  const signature = findSignature(result)
  if (!signature) {
    throw new Error('Circle did not return a usable EVM signature for this cancellation.')
  }
  return signature
}


// Operator preparation only. The caller retains attemptId for safe retries.
// Returns candidate metadata; never saves it as the active wallet session.
export async function prepareCircleEvmReplacement(session: CircleEvmEmailSession, attemptId: string, privyAccessToken: string, shouldContinue: () => boolean = () => true) {
  if (session.chain !== 'base' || session.wallet.blockchain !== 'BASE') throw new Error('Unlock the current Base wallet first.')
  const sdk = authenticatedSdk(session)
  const checkActive = () => { if (!shouldContinue()) throw new Error('Wallet preparation was closed.') }
  checkActive()
  return prepareEvmReplacement(attemptId, {
    list: async () => (await circleWalletApi<{ wallets: CircleEvmWallet[] }>({
      action: 'listEvmReplacement', userToken: session.userToken, attemptId,
      walletId: session.wallet.id, walletAddress: session.wallet.address,
    }, { privyAccessToken })).wallets,
    create: request => { checkActive(); return circleWalletApi<{ challengeId?: string }>({
      action: 'prepareEvmReplacement', userToken: session.userToken, attemptId: request.idempotencyKey,
      walletId: session.wallet.id, walletAddress: session.wallet.address,
    }, { privyAccessToken }) },
    align: () => { checkActive(); return circleWalletApi<{ challengeId?: string; walletReady?: boolean }>({
      action: 'alignEvmReplacement', userToken: session.userToken, attemptId,
      walletId: session.wallet.id, walletAddress: session.wallet.address,
    }, { privyAccessToken }) },
    approve: challengeId => { checkActive(); return executeChallengeWithTimeout(sdk, challengeId, 'Wallet preparation timed out. Recheck this attempt before trying again.') },
  })
}

export async function reviewCircleEvmReplacement(session: CircleEvmEmailSession, attemptId: string, privyAccessToken: string) {
  return circleWalletApi<import('../pocket/lib/pocketMigrationReview').PocketMigrationReview>({
    action: 'reviewEvmReplacement', userToken: session.userToken, attemptId,
    walletId: session.wallet.id, walletAddress: session.wallet.address,
  }, { privyAccessToken })
}

export async function restoreBrowserCheckoutWallet(session:CircleEvmEmailSession, privyAccessToken:string, chain:CircleEvmEmailSession['chain']):Promise<CircleEvmEmailSession> {
  const {wallet}=await circleWalletApi<{wallet:CircleEvmWallet}>({action:'restoreCheckoutWallet',userToken:session.userToken,chain},{privyAccessToken})
  return {...session,chain,wallet,...(chain==='ethereum'||chain==='polygon'?{additionalWallets:{...session.additionalWallets,[chain]:wallet}}:{})}
}

export async function restoreActivatedCircleEvmSession(session: CircleEvmEmailSession, privyAccessToken: string) {
  const result = await circleWalletApi<{wallets: Record<'base' | 'arbitrum' | 'arc', CircleEvmWallet>}>({ action: 'restoreActivatedEvmWallets', userToken: session.userToken }, { privyAccessToken })
  const { applyActivatedWalletSession } = await import('../pocket/lib/pocketActivatedWalletSession')
  return applyActivatedWalletSession(session, result.wallets)
}

export async function approveCircleMigrationChallenge(session: CircleEvmEmailSession, challengeId: string, signal?: AbortSignal, checkConfirmed?:()=>Promise<boolean>) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(challengeId)) throw new Error('Invalid wallet migration challenge.')
  return executeRecoverableCircleApproval(authenticatedSdk(session), challengeId, sdkError, signal, 120_000, checkConfirmed)
}

export async function recoverCircleEvmBridgeChallenge(session:CircleEvmEmailSession,idempotencyKey:string,privyAccessToken:string){
 const data=await circleWalletApi<{challengeId?:string}>({action:'recoverEvmBridge',userToken:session.userToken,walletId:session.wallet.id,walletAddress:session.wallet.address,chain:session.chain,idempotencyKey},{privyAccessToken})
 return data.challengeId
}

export type CircleEvmBridgeReservation={managed?:boolean;status?:string;challengeId?:string;txHash?:string;sourceOutcome?:string;reservationReleased?:boolean;verificationPending?:boolean}
export async function readCircleEvmBridgeReservation(session:CircleEvmEmailSession,idempotencyKey:string,privyAccessToken:string){
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey))return {managed:false} as CircleEvmBridgeReservation
 return circleWalletApi<CircleEvmBridgeReservation>({action:'recoverEvmBridge',userToken:session.userToken,walletId:session.wallet.id,walletAddress:session.wallet.address,chain:session.chain,idempotencyKey,reservationVersion:'1'},{privyAccessToken})
}
