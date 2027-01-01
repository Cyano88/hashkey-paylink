import {formatPocketCashReviewAmount} from '../pocket/lib/pocketAmountDisplay'
import { createCircleSdk } from './createCircleSdk'
import { installCircleApprovalSurface } from './circleApprovalSurface'
import { executeRecoverableCircleApproval } from './circleRecoverableApproval'
import { W3SSdk } from '@circle-fin/w3s-pw-web-sdk'
import { Capacitor } from '@capacitor/core'
import { takePocketPaymentApproval } from '../pocket/lib/pocketPaymentApproval'

type CircleSdkError = {
  message: string
}

type CircleChallengeResult = {
  type: string
  status: string
  data?: {
    signedTransaction?: string
  }
}

type CircleEmailLoginResult = {
  userToken: string
  encryptionKey: string
  refreshToken?: string
}

type SolanaCircleWallet = {
  id: string
  address: string
  blockchain: string
}

export type SolanaEmailSession = {
  userToken: string
  encryptionKey: string
  refreshToken?: string
  deviceId?: string
  wallet: SolanaCircleWallet
}

const APP_ID = import.meta.env.VITE_CIRCLE_USER_WALLET_APP_ID as string | undefined
const POCKET_NATIVE_ORIGIN = 'https://pocket.hashpaylink.com'

function circleRuntimeUrl(path: string) {
  return Capacitor.isNativePlatform() ? `${POCKET_NATIVE_ORIGIN}${path}` : path
}
const CIRCLE_EMAIL_VERIFICATION_TIMEOUT_MS = 10 * 60 * 1000

export function canUseCircleSolanaEmailWallet() {
  return !!APP_ID
}

function isSolanaAddress(address: string) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
}

function apiError(data: { error?: string; message?: string; code?: number }) {
  const msg = data.error ?? data.message ?? 'Circle Solana wallet request failed.'
  if (data.code === 155106 || msg.toLowerCase().includes('already initialized')) return 'already_initialized'
  return msg
}

function readableError(err: unknown) {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    const json = JSON.stringify(err)
    return json && json !== '{}' ? json : 'Circle Solana wallet request failed.'
  } catch {
    return 'Circle Solana wallet request failed.'
  }
}

function emailVerificationError(err: unknown) {
  const message = readableError(err)
  const lower = message.toLowerCase()
  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network error') ||
    lower.includes('load failed')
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

async function circleSolanaApi<T>(payload: Record<string, unknown>, privyAccessToken?: string): Promise<T> {
  const action = typeof payload.action === 'string' ? payload.action : ''
  const paymentAction = /^(execute|signPayment|signOwnWalletBridge)/.test(action)
  const pocketClient = paymentAction && (Capacitor.isNativePlatform() || window.location.hostname === 'pocket.hashpaylink.com' || window.location.pathname.includes('/pocket'))
  const approval = paymentAction && action !== 'signOwnWalletBridge' ? takePocketPaymentApproval() : null
  const res = await fetch(circleRuntimeUrl('/api/circle-solana-email'), {
    method: 'POST',
    ...(action === 'getChallenge' || action === 'getTransaction' ? { signal: AbortSignal.timeout(12_000) } : {}),
    headers: { 'Content-Type': 'application/json', ...(privyAccessToken ? { Authorization: 'Bearer ' + privyAccessToken } : {}), ...(pocketClient ? { 'X-Pocket-Client': '1' } : {}), ...(approval ? { 'X-Pocket-Payment-Approval': approval.token, Authorization: approval.authorization } : {}) },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({})) as { ok?: boolean; error?: string; message?: string; code?: number }
  if (!res.ok || data.ok === false) throw new Error(apiError(data))
  return data as T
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

function applyHashPayLinkCircleSolanaUi(sdk: W3SSdk, bridge?: {asset?: 'USDC'|'USDT'|'SOL';purpose?:'send'|'swap'|'cash'|'bridge';amount:string;totalAmount?:string;destinationAddress:string}, prediction?: {ticker:string;binary?:boolean;side:'up'|'down';inputCash:string;outcomeCash:string}, withdrawal?: {deposit?:boolean;inputCash:string;outputUsdc:string}) {
  const asset=bridge?.asset??'USDC'
  const amount=bridge&&formatPocketCashReviewAmount(bridge.amount,asset)
  const total=bridge?.totalAmount&&formatPocketCashReviewAmount(bridge.totalAmount,asset)
  sdk.setThemeColor({
    backdrop: '#020617',
    backdropOpacity: 0.42,
    bg: '#FFFFFF',
    error: '#DC2626',
    textMain: '#111827',
    textMain2: '#374151',
    textAuxiliary: '#6B7280',
    titleGradients: ['#111827', '#0071E3'],
  })
  sdk.setResources({
    dAppIcon: '/hash-logo.png',
    transactionTokenIcon: bridge?.asset==='SOL'?'/brand/solana-logo.jpeg':bridge?.asset==='USDT'?'/brand/usdt.svg':'/brand/circle-logo.jpeg',
  })
  sdk.setLocalizations({
    common: {
      continue: 'Continue',
      confirm: 'Confirm',
      sign: 'Approve',
    },
    ...(bridge?{signatureRequest:{subtitle:amount+' '+asset+' on Solana'},transactionRequest:{
      title:bridge.purpose==='cash'?'Confirm top-up':bridge.purpose==='swap'?'Confirm swap':bridge.purpose==='send'?'Confirm send':'Confirm bridge',subtitle:amount+' '+asset+' from Solana',
      toLabel:'Recipient',to:[bridge.destinationAddress.slice(0,6)+'...'+bridge.destinationAddress.slice(-4)],
      totalLabel:'Total',total:total?[total+' '+asset]:undefined,
      mainCurrency:{amount:amount!,symbol:asset},
      rawTxDescription:bridge.purpose==='cash'?'Top-up details':bridge.purpose==='swap'?'Swap details':bridge.purpose==='send'?'Transfer details':'Bridge details',rawTx:bridge.purpose==='cash'?'Approve top-up':bridge.purpose==='swap'?'Approve swap':bridge.purpose==='send'?'Approve transfer':'Approve bridge',
    }}:prediction?{signatureRequest:{subtitle:'CASH '+prediction.inputCash+' on Solana'},transactionRequest:{
      title:'Confirm prediction',subtitle:prediction.binary?(prediction.side==='up'?'Yes':'No')+' · '+prediction.ticker:prediction.ticker+' '+(prediction.side==='up'?'Up':'Down'),
      toLabel:'Market',to:[prediction.ticker],totalLabel:'Payout if won',total:[prediction.outcomeCash+' CASH'],
      mainCurrency:{amount:prediction.inputCash,symbol:'CASH'},rawTxDescription:'Order details',rawTx:'Approve prediction',
    }}:withdrawal?.deposit?{transactionRequest:{
      title:'Confirm deposit',subtitle:withdrawal.inputCash+' USDC to CASH',
      toLabel:'Receive in',to:['World balance'],
      totalLabel:'Estimated CASH received',total:[withdrawal.outputUsdc+' CASH'],
      mainCurrency:{amount:withdrawal.inputCash,symbol:'USDC'},
      rawTxDescription:'Deposit details',rawTx:'Approve deposit',
    }}:withdrawal?{transactionRequest:{
      title:'Confirm withdrawal',subtitle:withdrawal.inputCash+' CASH to USDC',
      toLabel:'Receive in',to:['Your Pocket Solana wallet'],
      totalLabel:'Estimated USDC received',total:[withdrawal.outputUsdc+' USDC'],
      mainCurrency:{amount:withdrawal.inputCash,symbol:'CASH'},
      rawTxDescription:'Withdrawal details',rawTx:'Approve withdrawal',
    }}:{}),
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
  })
}

async function getWallet(userToken: string): Promise<SolanaCircleWallet | null> {
  const data = await circleSolanaApi<{ wallet?: SolanaCircleWallet | null }>({
    action: 'listWallets',
    userToken,
  })
  return data.wallet ?? null
}

async function ensureInitializedWallet(sdk: W3SSdk, userToken: string, encryptionKey: string) {
  sdk.setAuthentication({ userToken, encryptionKey })
  let wallet = await getWallet(userToken)
  if (wallet) return wallet

  try {
      const init = await circleSolanaApi<{ challengeId?: string }>({
        action: 'initializeUser',
        userToken,
      })
      if (init.challengeId) await executeChallenge(sdk, init.challengeId)
  } catch (err) {
    if (readableError(err) !== 'already_initialized') throw err
  }

  wallet = await getWallet(userToken)
  if (wallet) return wallet

  const created = await circleSolanaApi<{ challengeId?: string }>({
    action: 'createWallet',
    userToken,
  })
  if (!created.challengeId) throw new Error('Circle did not return a Solana wallet challenge.')
  await executeChallenge(sdk, created.challengeId)

  wallet = await getWallet(userToken)
  if (!wallet) throw new Error('Circle Solana wallet is not ready yet.')
  return wallet
}

export async function connectCircleSolanaEmailWallet(email: string): Promise<SolanaEmailSession> {
  if (!APP_ID) throw new Error('Circle Solana email wallet is not configured.')
  const sdk = createCircleSdk({ appSettings: { appId: APP_ID } })
  applyHashPayLinkCircleSolanaUi(sdk)
  const deviceId = await sdk.getDeviceId()
  const otp = await circleSolanaApi<{
    deviceToken: string
    deviceEncryptionKey: string
    otpToken: string
  }>({
    action: 'requestEmailOtp',
    deviceId,
    email,
  })
  let currentOtp = otp
  const restorePocketViewport = capturePocketViewport()

  let removeCircleSurface = () => {}
  let removeLoginListener = () => {}
  const login = await withTimeout(new Promise<CircleEmailLoginResult>((resolve, reject) => {
    const handleClose = (event: MessageEvent) => {
      const frame = document.getElementById('sdkIframe') as HTMLIFrameElement | null
      if (event.origin !== 'https://pw-auth.circle.com' || event.source !== frame?.contentWindow || !isCircleCloseMessage(event.data)) return
      window.removeEventListener('message', handleClose)
      restorePocketViewport()
      reject(new Error('Payment cancelled. Try again.'))
    }
    const onLoginComplete = (error?: unknown, result?: CircleEmailLoginResult) => {
      window.removeEventListener('message', handleClose)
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
        appSettings: { appId: APP_ID },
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
      void circleSolanaApi<typeof currentOtp>({
        action: 'requestEmailOtp',
        deviceId,
        email,
      }).then(nextOtp => {
        currentOtp = nextOtp
        refreshOtpConfig()
      }).catch(err => {
        closeCircleSdkModal()
        window.removeEventListener('message', handleClose)
        reject(new Error(emailVerificationError(err)))
      })
    })
    removeCircleSurface = installCircleApprovalSurface(() => {
      closeCircleSdkModal()
      window.removeEventListener('message', handleClose)
      restorePocketViewport()
      reject(new Error('Payment cancelled.'))
    }, 'Cancel Circle sign in')
    refreshOtpConfig()
    try {
      sdk.verifyOtp()
    } catch (err) {
      window.removeEventListener('message', handleClose)
      closeCircleSdkModal()
      reject(new Error(emailVerificationError(err)))
    }
  }), CIRCLE_EMAIL_VERIFICATION_TIMEOUT_MS, 'Code expired. Request a new code.').finally(() => { removeCircleSurface(); removeLoginListener(); closeCircleSdkModal(); restorePocketViewport() })

  const wallet = await ensureInitializedWallet(sdk, login.userToken, login.encryptionKey)
  if (!isSolanaAddress(wallet.address)) {
    throw new Error('Circle returned a non-Solana wallet address. Check that the User-Controlled Wallet App ID and API key are both Mainnet and Solana-enabled.')
  }
  return {
    userToken: login.userToken,
    encryptionKey: login.encryptionKey,
    refreshToken: login.refreshToken,
    deviceId,
    wallet,
  }
}

export async function resumeCircleSolanaEmailWallet(
  authentication: Pick<SolanaEmailSession, 'userToken' | 'encryptionKey' | 'refreshToken' | 'deviceId'>,
  expectedWalletAddress?: string,
): Promise<SolanaEmailSession> {
  if (!APP_ID) throw new Error('Circle Solana email wallet is not configured.')
  const sdk = createCircleSdk({
    appSettings: { appId: APP_ID },
    authentication: {
      userToken: authentication.userToken,
      encryptionKey: authentication.encryptionKey,
    },
  })
  applyHashPayLinkCircleSolanaUi(sdk)
  const wallet = await ensureInitializedWallet(sdk, authentication.userToken, authentication.encryptionKey)
  if (!isSolanaAddress(wallet.address)) throw new Error('Circle returned an invalid Solana wallet.')
  if (expectedWalletAddress && wallet.address !== expectedWalletAddress) {
    throw new Error('Fingerprint approval opened a different Solana wallet. Nothing was sent.')
  }
  return { ...authentication, wallet }
}

function findCircleString(value: unknown, keys: string[]): string | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  for (const key of keys) {
    if (typeof record[key] === 'string' && record[key]) return record[key] as string
  }
  for (const nested of Object.values(record)) {
    const found = findCircleString(nested, keys)
    if (found) return found
  }
  return null
}

function solanaTransactionHash(value: unknown) {
  const candidate = findCircleString(value, ['txHash', 'transactionHash', 'tx_hash'])
  return candidate && /^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(candidate) ? candidate : null
}

function circleTransactionId(value: unknown): string | null {
  const candidate = findCircleString(value, ['transactionId', 'transactionID'])
  if (candidate && candidate.length <= 256) return candidate
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const correlations = record.correlationIds
  if (Array.isArray(correlations)) {
    const transactionId = correlations.find(item => typeof item === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item))
    if (typeof transactionId === 'string') return transactionId
  }
  for (const nested of Object.values(record)) {
    const transactionId = circleTransactionId(nested)
    if (transactionId) return transactionId
  }
  return null
}

async function pollCircleSolanaTransaction(userToken: string, transactionId: string, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await circleSolanaApi<{ transaction?: Record<string, unknown> }>({
      action: 'getTransaction',
      userToken,
      transactionId,
      chain: 'solana',
    })
    const txHash = solanaTransactionHash(data.transaction)
    const state = String(data.transaction?.state ?? data.transaction?.status ?? '').toUpperCase()
    if (state.includes('CANCEL')) throw Object.assign(new Error('Circle wallet confirmation was cancelled.'),{terminalFailure:true})
    if (state.includes('FAIL') || state.includes('DENIED')) {
      throw Object.assign(new Error('Circle Solana transfer failed.'),{terminalFailure:true})
    }
    if(txHash&&['CONFIRMED','COMPLETE','COMPLETED'].includes(state))return txHash
    await new Promise(resolve => window.setTimeout(resolve, 2_500))
  }
  return null
}

async function pollCircleSolanaChallenge(userToken: string, challengeId: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await circleSolanaApi<{ challenge?: Record<string, unknown> }>({
      action: 'getChallenge',
      userToken,
      challengeId,
      chain: 'solana',
    })
    const transactionId = circleTransactionId(data.challenge)
    if (transactionId) return transactionId
    const state = String(data.challenge?.status ?? data.challenge?.state ?? '').toUpperCase()
    if (/FAIL|DENIED|CANCEL|EXPIRED/.test(state)) throw Object.assign(new Error('Circle Solana approval did not complete.'), { terminalFailure: true })
    await new Promise(resolve => window.setTimeout(resolve, 1_500))
  }
  return null
}

export async function reconcileCircleSolanaTransfer(params: {
  accessToken?: string
  session: SolanaEmailSession
  challengeId: string
  transactionId?: string
  timeoutMs?: number
}): Promise<{ state: 'submitted' | 'confirmed'; txHash: string; transactionId: string }> {
  if (params.challengeId.startsWith('relay:')) {
    if (!params.accessToken) throw new Error('Sign in again to check this payment.')
    const txHash = params.challengeId.slice(6)
    const { readSolanaRelayStatus, clearConfirmedSolanaRelay } = await import('./solanaPaymentFees')
    const deadline = Date.now() + (params.timeoutMs ?? 180_000)
    do {
      if (await readSolanaRelayStatus(txHash, params.accessToken, undefined, params.session.wallet.address)) {
        clearConfirmedSolanaRelay(params.session.wallet.address, txHash)
        return { state: 'confirmed' as const, txHash, transactionId: params.challengeId }
      }
      await new Promise(resolve => setTimeout(resolve, 2500))
    } while (Date.now() < deadline)
    return { state: 'submitted' as const, txHash: '', transactionId: params.challengeId }
  }
  const startedAt = Date.now()
  const timeoutMs = Math.max(2_500, params.timeoutMs ?? 180_000)
  const transactionId = params.transactionId || await pollCircleSolanaChallenge(
    params.session.userToken,
    params.challengeId,
    Math.min(30_000, timeoutMs),
  )
  if (!transactionId) return { state: 'submitted', txHash: '', transactionId: '' }
  const remaining = Math.max(2_500, timeoutMs - (Date.now() - startedAt))
  const txHash = await pollCircleSolanaTransaction(params.session.userToken, transactionId, remaining)
  return txHash
    ? { state: 'confirmed', txHash, transactionId }
    : { state: 'submitted', txHash: '', transactionId }
}

export async function sendCircleSolanaTransfer(params: {
  session: SolanaEmailSession
  recipient: string
  asset?: 'USDC' | 'USDT'
  amount: string
  idempotencyKey: string
  onChallenge?: (value: { challengeId: string; transactionId: string }) => void
  onAccepted?: (value: { challengeId: string; transactionId: string }) => void
}): Promise<{ state: 'submitted' | 'confirmed'; txHash: string; challengeId: string; transactionId: string }> {
  if (!APP_ID) throw new Error('Circle Solana email wallet is not configured.')
  const sdk = createCircleSdk({
    appSettings: { appId: APP_ID },
    authentication: {
      userToken: params.session.userToken,
      encryptionKey: params.session.encryptionKey,
    },
  })
  applyHashPayLinkCircleSolanaUi(sdk)
  const challenge = await circleSolanaApi<{
    approval?: {asset: string}
    challengeId?: string
    transactionId?: string
    transaction?: Record<string, unknown>
  }>({
    action: 'executeSolanaTransfer',
    asset: params.asset ?? 'USDC',
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    walletAddress: params.session.wallet.address,
    recipient: params.recipient,
    amount: params.amount,
    idempotencyKey: params.idempotencyKey,
  })
  if (!challenge.challengeId) throw new Error('Circle did not return a Solana transfer challenge.')
  if (params.asset === 'USDT' && challenge.approval?.asset !== 'USDT') throw new Error('The transfer approval does not match USDT.')
  params.onChallenge?.({ challengeId: challenge.challengeId, transactionId: circleTransactionId(challenge) ?? '' })
  let result: CircleChallengeResult
  try {
    result = await withTimeout(executeChallenge(sdk, challenge.challengeId), 120_000, 'Payment confirmation is taking longer than usual.')
  } catch (reason) {
    if (reason instanceof Error && /\bcancel(?:led|ed)\b/i.test(reason.message)) throw reason
    const transactionId = await pollCircleSolanaChallenge(params.session.userToken, challenge.challengeId, 8_000).catch(reason => { if (reason?.terminalFailure) throw reason; return null })
    const txHash = transactionId ? await pollCircleSolanaTransaction(params.session.userToken, transactionId, 8_000).catch(reason => { if (reason?.terminalFailure) throw reason; return null }) : null
    if (transactionId || txHash) {
      params.onAccepted?.({ challengeId: challenge.challengeId, transactionId: transactionId ?? '' })
    }
    return { state: txHash ? 'confirmed' : 'submitted', txHash: txHash ?? '', challengeId: challenge.challengeId, transactionId: transactionId ?? '' }
  }
  params.onAccepted?.({ challengeId: challenge.challengeId, transactionId: circleTransactionId(result) ?? circleTransactionId(challenge) ?? '' })
  const directHash = solanaTransactionHash(result)
  // A signature alone is submission evidence, never settlement proof.
  let transactionId = circleTransactionId(result) ?? circleTransactionId(challenge)
  if (!transactionId) {
    try {
      transactionId = await pollCircleSolanaChallenge(params.session.userToken, challenge.challengeId, 5_000)
    } catch (reason) {
      if ((reason as {terminalFailure?: boolean})?.terminalFailure) throw reason
      return { state: 'submitted', txHash: directHash ?? '', challengeId: challenge.challengeId, transactionId: '' }
    }
  }
  if (transactionId) {
    try {
      const txHash = await pollCircleSolanaTransaction(params.session.userToken, transactionId, 5_000)
      if (txHash) return { state: 'confirmed', txHash, challengeId: challenge.challengeId, transactionId }
    } catch (reason) {
      if((reason as {terminalFailure?:boolean})?.terminalFailure)throw reason
      // Circle already accepted the signed challenge. A status lookup outage
      // cannot turn that accepted transfer into a safe-to-retry failure.
      return { state: 'submitted', txHash: directHash ?? '', challengeId: challenge.challengeId, transactionId }
    }
  }
  return { state: 'submitted', txHash: directHash ?? '', challengeId: challenge.challengeId, transactionId: transactionId ?? '' }
}

export async function signCircleSolanaTransaction(params: {
  bridge?: { idempotencyKey?:string; reservationVersion?:number; purpose?: 'cash'; totalAmount?: string; asset?: 'USDC' | 'USDT'; bridgeId?: string; quoteToken?: string; destination: 'base' | 'arbitrum' | 'arc' | 'ethereum' | 'polygon' | 'bsc' | 'xlayer'; destinationAddress: string; amount: string; accessToken: string }
  session: SolanaEmailSession
  rawTransaction: string
  memo: string
}) {
  if (!APP_ID) throw new Error('Circle Solana email wallet is not configured.')
  const sdk = createCircleSdk({
    appSettings: { appId: APP_ID },
    authentication: {
      userToken: params.session.userToken,
      encryptionKey: params.session.encryptionKey,
    },
  })
  applyHashPayLinkCircleSolanaUi(sdk, params.bridge)
  const challenge = await circleSolanaApi<{ challengeId?: string }>({
    action: params.bridge ? 'signOwnWalletBridge' : 'signPayment',
    ...(params.bridge ? { idempotencyKey:params.bridge.idempotencyKey, reservationVersion:params.bridge.reservationVersion, asset:params.bridge.asset, bridgeId:params.bridge.bridgeId, walletAddress:params.session.wallet.address, quoteToken:params.bridge.quoteToken, destination: params.bridge.destination, destinationAddress: params.bridge.destinationAddress, amount: params.bridge.amount } : {}),
    userToken: params.session.userToken,
    walletId: params.session.wallet.id,
    rawTransaction: params.rawTransaction,
    memo: params.memo,
  }, params.bridge?.accessToken)
  if (!challenge.challengeId) throw new Error('Circle did not return a signing challenge.')
  const result = await executeChallenge(sdk, challenge.challengeId)
  if (result.type !== 'SIGN_TRANSACTION' || !result.data?.signedTransaction) {
    throw new Error(`Circle did not return a signed Solana transaction. Status: ${result.status || 'unknown'}`)
  }
  return result.data.signedTransaction
}

/** Executes a Circle challenge already created by the server-side bridge journal.
 * It only returns signed bytes; broadcasting remains with the journal runtime. */
export async function executeCircleSolanaEmailChallenge(params:{session:SolanaEmailSession;challengeId:string;approval:{asset:'SOL'|'USDC'|'USDT';amount:string;totalAmount:string;destinationAddress:string}}){
  if(!APP_ID)throw new Error('Circle Solana email wallet is not configured.')
  if(!params.challengeId||params.challengeId.length>256)throw new Error('Circle signing challenge is unavailable.')
  const sdk=createCircleSdk({appSettings:{appId:APP_ID},authentication:{userToken:params.session.userToken,encryptionKey:params.session.encryptionKey}})
  applyHashPayLinkCircleSolanaUi(sdk,{...params.approval})
  const result=await executeChallenge(sdk,params.challengeId)
  if(result.type!=='SIGN_TRANSACTION'||!result.data?.signedTransaction)throw new Error(`Circle did not return a signed Solana transaction. Status: ${result.status||'unknown'}`)
  return result.data.signedTransaction
}

/** Executes a Circle challenge for a World prediction order already created by the
 * server-side order journal. Returns signed bytes only; broadcasting stays server-side. */
export async function executeCirclePredictionOrderChallenge(params:{session:SolanaEmailSession;challengeId:string;prediction:{ticker:string;binary?:boolean;side:'up'|'down';inputCash:string;outcomeCash:string}}){
  if(!APP_ID)throw new Error('Circle Solana email wallet is not configured.')
  if(!params.challengeId||params.challengeId.length>256)throw new Error('Circle signing challenge is unavailable.')
  const sdk=createCircleSdk({appSettings:{appId:APP_ID},authentication:{userToken:params.session.userToken,encryptionKey:params.session.encryptionKey}})
  applyHashPayLinkCircleSolanaUi(sdk,undefined,params.prediction)
  const result=await executeChallenge(sdk,params.challengeId)
  if(result.type!=='SIGN_TRANSACTION'||!result.data?.signedTransaction)throw new Error(`Circle did not return a signed Solana transaction. Status: ${result.status||'unknown'}`)
  return result.data.signedTransaction
}

export async function executeCirclePredictionWithdrawalChallenge(params:{session:SolanaEmailSession;challengeId:string;withdrawal:{deposit?:boolean;inputCash:string;outputUsdc:string}}){
  if(!APP_ID)throw new Error('Circle Solana email wallet is not configured.')
  if(!params.challengeId||params.challengeId.length>256)throw new Error('Circle signing challenge is unavailable.')
  const sdk=createCircleSdk({appSettings:{appId:APP_ID},authentication:{userToken:params.session.userToken,encryptionKey:params.session.encryptionKey}})
  applyHashPayLinkCircleSolanaUi(sdk,undefined,undefined,params.withdrawal)
  const result=await executeChallenge(sdk,params.challengeId)
  if(result.type!=='SIGN_TRANSACTION'||!result.data?.signedTransaction)throw new Error(`Circle did not return a signed Solana transaction. Status: ${result.status||'unknown'}`)
  return result.data.signedTransaction
}

export async function executeCircleNativeSolanaChallenge(params:{session:SolanaEmailSession;challengeId:string;amount:string;totalAmount:string;recipient:string;purpose?:'swap'|'bridge'|'cash';asset?:'SOL'|'USDC'|'USDT'}) {
  if(!APP_ID||!params.challengeId||params.challengeId.length>256)throw Error('Reconnect your Solana wallet.')
  const sdk=createCircleSdk({appSettings:{appId:APP_ID},authentication:{userToken:params.session.userToken,encryptionKey:params.session.encryptionKey}})
  applyHashPayLinkCircleSolanaUi(sdk,{asset:params.asset||'SOL',purpose:params.purpose||'send',amount:params.amount,totalAmount:params.totalAmount,destinationAddress:params.recipient})
  const result=await executeChallenge(sdk,params.challengeId)
  if(result.type!=='SIGN_TRANSACTION'||!result.data?.signedTransaction)throw Error('Transfer approval has not completed. Check its status before trying again.')
  return result.data.signedTransaction
}
