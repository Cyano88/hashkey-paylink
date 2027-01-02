import {isMarketSigner} from './pocket/polymarket-signer.js'
import {validNativeSendReference} from './pocket/native-send-challenge-recovery.js'
import {assertMerchantFeeBinding,rememberMerchantFeeQuote} from './merchant-checkout-fees.js'
import {providerUsageFetch,circleUsageOperation} from './pocket/provider-usage.js'
import {quoteEvmBridgeFee,sealEvmBridgeFee,openEvmBridgeFee} from './pocket/evm-bridge-reimbursement.js'
import {POCKET_USDT_ASSETS, supportsPocketUsdt} from '../src/pocket/lib/pocketUsdtAssets.js'
import {baseStablecoin} from '../src/lib/baseStablecoins.js'
import { paymentBalanceError } from './payment-balance-error.js'
import { readEvmRpc } from './evm-read.js'
import { checkoutRouting, createPaymentFeeQuote, verifyPaymentFeeQuote, type PaymentFeeBinding } from './payment-fee-quotes.js'
import { readNativeUsdcRate, nativeFeeToUsdcUnits } from './payment-network-fees.js'
import { paymentFeeBreakdown, EVM_PLATFORM_TREASURY, checkoutEvmTransfers, type CheckoutRouting } from '../src/lib/platformFees.js'
import { missingPocketEvmWalletPlan } from './pocket/wallet-setup.js'
import { hasRenderDurableStore, readDurableJson, writeDurableJson, mutateDurableJson } from './render-durable-store.js'
import { withOrdinaryWalletMutation } from './pocket/wallet-migration-guard.js'
import type { Request, Response } from 'express'
import { consumePocketPaymentApproval, requiresPocketPaymentApproval } from './pocket/payment-security.js'
import crypto from 'crypto'
import { inspectEvmReplacement, isEvmReplacementCandidate, replacementBatchRequest, replacementAlignmentRef, replacementAlignmentRequest, canAlignReplacementInventory } from '../src/lib/circleEvmReplacement.js'
import { PublicKey } from '@solana/web3.js'
import { encodeFunctionData, formatUnits, isAddress, parseAbi, parseUnits } from 'viem'
import { CCTP_DOMAIN, CCTP_FORWARD_HOOK, CCTP_TOKEN_MESSENGER_V2, cctpForwardHookForSolana, cctpMintRecipient, readCctpForwardQuote, solanaRecipient, type PocketBridgeNetwork } from './pocket/cctp.js'
import {
  requireCircleGasStationEvmWallet,
  type CircleGasStationEvmChain,
} from './circle-evm-gas-station.js'
import { requireCircleSolanaGasStationWallet } from './circle-solana-gas-station.js'
import { circleLinkKey, readCircleLink, findPaymentCircleLinkByWallet, verifiedPrivyUser } from './privy-circle-link.js'

const EVM_TREASURY = EVM_PLATFORM_TREASURY
const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const BPS_DENOMINATOR = 10_000n

const EVM_CHAINS = {
  ethereum: { blockchain: 'ETH', tokenAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
  polygon: { blockchain: 'MATIC', tokenAddress: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' },
  base: {
    blockchain: 'BASE',
    tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  },
  arbitrum: {
    blockchain: 'ARB',
    tokenAddress: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
  },
  arc: {
    blockchain: 'ARC',
    tokenAddress: '0x3600000000000000000000000000000000000000',
  },
} as const

const ERC20_TRANSFER_ABI = parseAbi(['function transfer(address to, uint256 amount) returns (bool)'])
const ERC20_APPROVE_ABI = parseAbi(['function approve(address spender, uint256 amount) returns (bool)'])
const CCTP_TOKEN_MESSENGER_ABI = parseAbi(['function depositForBurnWithHook(uint256 amount,uint32 destinationDomain,bytes32 mintRecipient,address burnToken,bytes32 destinationCaller,uint256 maxFee,uint32 minFinalityThreshold,bytes hookData) returns (uint64 nonce)'])
const SMART_WALLET_BATCH_ABI = parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const STREAM_FACTORY_ABI = parseAbi([
  'function createStream(address recipient,uint256 totalAmount,uint64 startTime,uint64 endTime,bytes32 salt) returns (address vault)',
])
const CHECKPOINT_FACTORY_ABI = parseAbi([
  'function createCheckpointVault(address recipient,bytes32 contentId,uint256 totalAmount,bytes32 salt) returns (address vault)',
])
const CHECKPOINT_VAULT_ABI = parseAbi(['function refund()'])
const ARENA_ESCROW_ABI = parseAbi(['function join()', 'function refund()'])

type CircleResponse<T = unknown> = {
  data?: T
  code?: number
  message?: string
  error?: string
}

function isTestnetBlockchain(blockchain: string | undefined) {
  return !!blockchain && blockchain.toUpperCase().includes('TESTNET')
}

function circleBaseUrl() {
  const raw = (process.env.CIRCLE_BASE_URL ?? 'https://api.circle.com').replace(/\/+$/, '')
  return raw.replace(/\/v1(?:\/w3s)?$/i, '')
}

function circleMainnetApiKey() {
  return process.env.CIRCLE_API_KEY
}

function circleTestnetApiKey() {
  return process.env.CIRCLE_TEST_API_KEY ?? process.env.CIRCLE_API_KEY_TEST
}

function solanaBlockchain() {
  return process.env.CIRCLE_SOLANA_BLOCKCHAIN ?? 'SOL'
}

function circleApiKey(input?: { chain?: string; blockchain?: string }) {
  const chain = input?.chain?.toLowerCase()
  const needsTestKey = isTestnetBlockchain(input?.blockchain)
  const mainnetKey = circleMainnetApiKey()
  const testnetKey = circleTestnetApiKey()
  if (needsTestKey) {
    if (testnetKey) return testnetKey
    if (mainnetKey?.startsWith('TEST_API')) return mainnetKey
    throw new Error('Arc Mainnet email wallet is not configured')
  }
  if (mainnetKey && !mainnetKey.startsWith('TEST_')) return mainnetKey
  throw new Error('CIRCLE_API_KEY not configured')
}

function circleHeaders(userToken?: string, apiKey = circleApiKey()) {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    'X-Request-Id': crypto.randomUUID(),
    ...(userToken ? { 'X-User-Token': userToken } : {}),
  }
}

type CircleInit = {
  migrationInternal?: boolean
  signal?: AbortSignal
  method?: string
  body?: string
  userToken?: string
  apiKey?: string
  headers?: Record<string, string>
}

async function circleJson<T extends Record<string, unknown> = Record<string, unknown>>(path: string, init: CircleInit = {}): Promise<T> {
  const { apiKey, migrationInternal, ...requestInit } = init
  if(!migrationInternal && init.method==='POST' && /^\/v1\/w3s\/user\/(transactions|sign)/.test(path) && init.body) {
    const request=JSON.parse(init.body)
    if(typeof request.walletId==='string' && request.walletId)return withOrdinaryWalletMutation(request.walletId,()=>circleJson<T>(path,{...init,migrationInternal:true,signal:init.signal??AbortSignal.timeout(15_000)}))
  }
  const res = await providerUsageFetch({feature:'circle-wallet',operation:circleUsageOperation(path,init.method)})(`${circleBaseUrl()}${path}`, {
    ...requestInit,
    headers: {
      ...circleHeaders(init.userToken, apiKey),
      ...(init.headers ?? {}),
    },
  })
  const body = await res.json().catch(() => ({})) as CircleResponse<T>
  if (!res.ok) {
    console.error('[circle-solana-email] Circle API failed', {
      path,
      status: res.status,
      code: body.code,
      message: body.message ?? body.error,
    })
    const err = new Error(body.message ?? body.error ?? `Circle request failed: ${res.status}`)
    ;(err as Error & { status?: number; code?: number; body?: CircleResponse }).status = res.status
    ;(err as Error & { status?: number; code?: number; body?: CircleResponse }).code = body.code
    ;(err as Error & { status?: number; code?: number; body?: CircleResponse }).body = body
    throw err
  }
  if (migrationInternal && (!init.method || init.method === 'GET')) {
    return { ...body.data, migrationPageLink: res.headers.get('link') } as unknown as T
  }
  return body.data as T
}

function circleError(res: Response, err: unknown) {
  const e = err as Error & { status?: number; code?: number | string; remainingNgn?:number; dailyLimitNgn?:number;remainingUsd?:number;dailyLimitUsd?:number; body?: CircleResponse }
  if (e.message === 'CIRCLE_API_KEY not configured' || e.message === 'Arc Mainnet email wallet is not configured') {
    return res.status(503).json({ ok: false, error: e.message })
  }
  const detail = (() => {
    try {
      return e.body ? JSON.stringify(e.body).slice(0, 400) : undefined
    } catch {
      return undefined
    }
  })()
  return res.status(e.status ?? 500).json({
    ok: false,
    code: e.code ?? e.body?.code,
    error: e.body?.message ?? e.body?.error ?? e.message ?? 'Circle request failed',
    detail,
    ...(String(e.code).startsWith('KYC_')?{remainingNgn:e.remainingNgn,dailyLimitNgn:e.dailyLimitNgn,remainingUsd:e.remainingUsd,dailyLimitUsd:e.dailyLimitUsd}:{}),
  })
}

function isSolanaAddress(address: string) {
  try {
    const key = new PublicKey(address)
    return key.toBase58() === address
  } catch {
    return false
  }
}

function solanaWallet(wallets: Array<{ id: string; address: string; blockchain: string }>) {
  return wallets.find((wallet) =>
    (wallet.blockchain === solanaBlockchain() || wallet.blockchain === 'SOL') &&
    isSolanaAddress(wallet.address),
  )
}

function evmWallet(wallets: CircleUserWallet[], chain: keyof typeof EVM_CHAINS) {
  const expected = EVM_CHAINS[chain].blockchain
  const aliases: Record<keyof typeof EVM_CHAINS, string[]> = {
    ethereum: ['ETH'],
    polygon: ['MATIC'],
    base: ['BASE'],
    arbitrum: ['ARB', 'ARBITRUM', 'ARBITRUM-ONE', 'ARBITRUM_ONE', 'ARBITRUMONE'],
    arc: ['ARC'],
  }
  return wallets.find((wallet) => {
    if (isEvmReplacementCandidate(wallet)) return false
    const blockchain = String(wallet.blockchain ?? '').trim().toUpperCase()
    const accountType = String(wallet.accountType ?? '').trim().toUpperCase()
    const state = String(wallet.state ?? '').trim().toUpperCase()
    return (blockchain === expected || aliases[chain].includes(blockchain) || (chain === 'arbitrum' && blockchain.includes('ARB')))
      && accountType === 'SCA'
      && (!state || state === 'LIVE')
      && isAddress(wallet.address)
  })
}

export type CircleUserWallet = {
  custodyType?: string
  createDate?: string
  refId?: string
  id: string
  address: string
  blockchain: string
  accountType?: string
  state?: string
  scaCore?: string
}

export async function listCircleUserWallets(userToken: string, chain: string): Promise<CircleUserWallet[]> {
  const wallets=await listCircleInventory(userToken,chain)
  return wallets.filter(w=>!w.refId?.startsWith('pocket-biz-'))
}

export async function createBusinessWalletChallenge(userToken:string,refId:string,idempotencyKey:string){
  if(!userToken||!/^pocket-biz-[a-f0-9]{32}$/.test(refId))throw Error('Invalid business wallet request.')
  const result=await circleJson<{challengeId:string}>('/v1/w3s/user/wallets',{
    method:'POST',userToken,apiKey:circleApiKey({chain:'base'}),
    body:JSON.stringify({accountType:'SCA',blockchains:['BASE'],idempotencyKey,metadata:[{name:'Pocket Business',refId}]})
  })
  if(!result.challengeId)throw Error('Wallet setup incomplete.')
  return result.challengeId
}
export async function listCircleInventory(userToken: string, chain: string): Promise<CircleUserWallet[]> {
  if (!userToken) throw new Error('Missing Circle user token')
  const data = await circleJson<{ wallets: CircleUserWallet[] }>('/v1/w3s/wallets?pageSize=50', {
    method: 'GET',
    userToken,
    apiKey: circleApiKey({ chain }),
    headers: { accept: 'application/json' },
  })
  return data.wallets ?? []
}

export async function readCircleUserWallet(userToken: string, chain: string, walletId: string) {
  const data = await circleJson<{ wallet?: CircleUserWallet }>(
    `/v1/w3s/wallets/${encodeURIComponent(walletId)}`,
    {
      method: 'GET',
      userToken,
      apiKey: circleApiKey({ chain }),
      headers: { accept: 'application/json' },
    },
  )
  return data.wallet?.refId?.startsWith('pocket-biz-')?null:data.wallet ?? null
}

export async function verifyCircleSolanaSigningWallet(
  input: {userToken: string; walletId: string; walletAddress?: string},
  read = readCircleUserWallet,
) {
  // Read the selected wallet directly: a paginated wallet list can omit it.
  const wallet = await read(input.userToken, 'solana', input.walletId)
  if (!wallet || wallet.id !== input.walletId || wallet.blockchain !== solanaBlockchain()
    || !isSolanaAddress(wallet.address) || (wallet.state && wallet.state !== 'LIVE')
    || (input.walletAddress && wallet.address !== input.walletAddress)) {
    throw new Error('Reconnect your Solana wallet before continuing. Nothing was sent.')
  }
  return wallet
}

export async function createStockPermitChallenge(input:{userToken:string;walletId:string;data:string;memo:string}){
  return circleJson<{challengeId?:string}>('/v1/w3s/user/sign/typedData',{
    method:'POST',userToken:input.userToken,apiKey:circleApiKey({chain:'base'}),
    body:JSON.stringify({walletId:input.walletId,data:input.data,memo:input.memo})
  })
}

// Request-local only. Checking wallet ownership cannot create a challenge.
export async function prepareGatewayDepositIssue(input:{userToken:string;walletId:string;walletAddress:string;chain:'arc'|'base'}){
 const owned=await readCircleUserWallet(input.userToken,input.chain,input.walletId)
 const wallet=requireCircleGasStationEvmWallet({...input,wallets:owned?[owned]:[]})
 return (transaction:{callData:string;refId:string;idempotencyKey:string})=>issueVerifiedBatch({...input,...transaction},wallet)
}

export async function createCircleGasStationEvmChallenge(input: {
  userToken: string
  walletId: string
  walletAddress: string
  chain: CircleGasStationEvmChain
  callData: string
  refId: string
  idempotencyKey?: string
  beforeIssue?: () => Promise<void>
}) {
  const ownedWallet = await readCircleUserWallet(input.userToken, input.chain, input.walletId)
  const wallet = requireCircleGasStationEvmWallet({
    chain: input.chain,
    walletId: input.walletId,
    walletAddress: input.walletAddress,
    wallets: ownedWallet ? [ownedWallet] : [],
  })
  if(input.beforeIssue)await input.beforeIssue()
  return issueVerifiedBatch(input,wallet)
}

// Scoped to one request. The simulation and approval share the same verified
// wallet, user token and immutable calldata. No cross-request credential cache.
export async function prepareCircleGasStationBatch(input:Parameters<typeof estimateCircleOwnedEvmBatch>[0]){
 const fixed={...input}
 const owned=await readCircleUserWallet(fixed.userToken,fixed.chain,fixed.walletId)
 const wallet=requireCircleGasStationEvmWallet({...fixed,wallets:owned?[owned]:[]})
 const gas=await verifiedEstimator(fixed)(fixed.callData)
 return {gas,issue:({refId,idempotencyKey}:{refId:string;idempotencyKey:string})=>
   issueVerifiedBatch({...fixed,refId,idempotencyKey},wallet)}
}

function issueVerifiedBatch(input:Parameters<typeof createCircleGasStationEvmChallenge>[0],wallet:ReturnType<typeof requireCircleGasStationEvmWallet>){
  return circleJson<{
    challengeId?: string
    id?: string
    transactionId?: string
    transaction?: Record<string, unknown>
  }>('/v1/w3s/user/transactions/contractExecution', {
    method: 'POST',
    userToken: input.userToken,
    apiKey: circleApiKey({ chain: input.chain }),
    body: JSON.stringify({
      idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
      walletId: wallet.id,
      feeLevel: 'HIGH',
      refId: input.refId,
      contractAddress: wallet.address,
      callData: input.callData,
    }),
  })
}

export async function createCircleArcUserContractChallenge(input: {
  userToken: string
  walletId: string
  walletAddress: string
  callData: string
  idempotencyKey: string
  refId: string
}) {
  if (!input.userToken || input.userToken.length > 8_000) throw new Error('A valid Circle wallet session is required.')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
    throw new Error('Circle challenge idempotency key must be a UUID v4.')
  }
  if (!input.walletId || input.walletId.length > 256 || !isAddress(input.walletAddress)) {
    throw new Error('A valid linked Circle Arc wallet is required.')
  }
  if (!/^0x[0-9a-f]+$/i.test(input.callData) || input.callData.length > 32_000) {
    throw new Error('Prepared Circle Arc call data is invalid.')
  }
  if (!/^[a-zA-Z0-9:_-]{8,120}$/.test(input.refId)) throw new Error('Circle challenge reference is invalid.')
  return createCircleGasStationEvmChallenge({
    userToken: input.userToken,
    walletId: input.walletId,
    walletAddress: input.walletAddress,
    chain: 'arc',
    callData: input.callData,
    refId: input.refId,
    idempotencyKey: input.idempotencyKey,
  })
}

export async function readCircleArcUserChallenge(input: {
  userToken: string
  challengeId: string
}) {
  const userToken = String(input.userToken ?? '').trim()
  const challengeId = String(input.challengeId ?? '').trim()
  if (!userToken || userToken.length > 8_000) throw new Error('A valid Circle wallet session is required.')
  if (!challengeId || challengeId.length > 256 || !/^[a-zA-Z0-9_-]+$/.test(challengeId)) {
    throw new Error('Circle payer challenge id is invalid.')
  }
  const data = await circleJson<{ challenge?: Record<string, unknown> }>(
    `/v1/w3s/user/challenges/${encodeURIComponent(challengeId)}`,
    {
      method: 'GET',
      userToken,
      apiKey: circleApiKey({ chain: 'arc' }),
      headers: { accept: 'application/json' },
    },
  )
  return data.challenge ?? data
}

export async function readCircleArcUserTransaction(input: {
  userToken: string
  transactionId: string
}) {
  const userToken = String(input.userToken ?? '').trim()
  const transactionId = String(input.transactionId ?? '').trim()
  if (!userToken || userToken.length > 8_000) throw new Error('A valid Circle wallet session is required.')
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(transactionId)) {
    throw new Error('Circle payer transaction id is invalid.')
  }
  const data = await circleJson<{ transaction?: Record<string, unknown> }>(
    `/v1/w3s/transactions/${encodeURIComponent(transactionId)}`,
    {
      method: 'GET',
      userToken,
      apiKey: circleApiKey({ chain: 'arc' }),
      headers: { accept: 'application/json' },
    },
  )
  return data.transaction ?? data
}

function isBytes32(value: string | undefined): value is `0x${string}` {
  return typeof value === 'string' && /^0x[a-fA-F0-9]{64}$/.test(value)
}


function paymentToken(chain: keyof typeof EVM_CHAINS, asset: 'USDC' | 'USDT') {
  if (asset === 'USDC') return EVM_CHAINS[chain].tokenAddress
  if (!supportsPocketUsdt(chain)) throw Object.assign(new Error('USDT is not supported on this network.'), {status:400})
  return POCKET_USDT_ASSETS[chain].address
}
function paymentCallData(chain: keyof typeof EVM_CHAINS, recipient: string, recipientUnits: bigint, platformUnits: bigint, gasUnits: bigint, routing:CheckoutRouting, asset: 'USDC' | 'USDT' = 'USDC') {
  const target = paymentToken(chain, asset) as `0x${string}`
  const calls = [{ target, value: 0n, data: encodeFunctionData({ abi: ERC20_TRANSFER_ABI, functionName: 'transfer', args: [recipient as `0x${string}`, recipientUnits] }) }]
  for(const fee of checkoutEvmTransfers(routing,platformUnits,gasUnits)) calls.push({ target, value: 0n, data: encodeFunctionData({ abi: ERC20_TRANSFER_ABI, functionName: 'transfer', args: [fee.recipient, fee.units] }) })
  return encodeFunctionData({ abi: SMART_WALLET_BATCH_ABI, functionName: 'executeBatch', args: [calls] })
}
async function verifiedPayoutExemption(params: Record<string, string>, checkOnly = true, checkCapacity = true) {
  if (String(params.feeBps ?? '') !== '0') return false
  if (baseStablecoin(params.asset) !== 'USDC') throw Object.assign(new Error('This payout exemption is only valid for USDC.'), {status:400})
  if (!params.payoutIntentId || params.chain !== 'base') throw Object.assign(new Error('A verified payout is required for a fee exemption.'), { status: 400 })
  const { getPaycrestPosOrder } = await import('./paycrest-pos.js')
  const order = await getPaycrestPosOrder(params.payoutIntentId)
  const expired = order?.valid_until ? (!Number.isFinite(Date.parse(order.valid_until)) || Date.parse(order.valid_until) <= Date.now()) : false
  if (!order || expired || ['settled','completed','failed','expired','refunded'].includes(String(order.status).toLowerCase())
    || order.receive_address.toLowerCase() !== params.recipient.toLowerCase()
    || order.refund_address.toLowerCase() !== params.walletAddress.toLowerCase()
    || parseUnits(order.amount_usdc, 6).toString() !== params.totalUnits) throw Object.assign(new Error('Payout fee exemption does not match this payment.'), { status: 400 })
  if(['hosted-checkout','ngpos'].includes(order.source||'')){
    // Prove wallet ownership before reading or reserving another buyer's quota.
    const wallet=await readCircleUserWallet(params.userToken,'base',params.walletId)
    if(!wallet?.address||wallet.address.toLowerCase()!==params.walletAddress.toLowerCase())throw Object.assign(Error('Your wallet could not be verified.'),{status:403})
    const link=await findPaymentCircleLinkByWallet(params.walletId,params.walletAddress)
    if(!link?.privyUserId)throw Object.assign(Error('Sign in to continue.'),{status:401})
    const {checkCheckoutBuyerAllowance}=await import('./checkout-buyer-allowance.js')
    await checkCheckoutBuyerAllowance(link.privyUserId,order,checkOnly,checkCapacity)
  }else if(['bank-withdraw','bank-receive'].includes(order.source||'')){
    const link=await findPaymentCircleLinkByWallet(params.walletId,params.walletAddress)
    if(!link?.privyUserId)throw Object.assign(Error('Sign in to continue.'),{status:401})
    const {reservePocketBankAllowance}=await import('./pocket/transfer-allowance.js')
    await reservePocketBankAllowance(link.privyUserId,{id:order.intent_id,amount:order.amount_ngn,currency:order.fiat_currency||'NGN',usdc:order.amount_usdc,providerOrderId:order.paycrest_order_id},checkOnly)
  }
  return true
}


export async function gatewayBaseUsdcBalance(wallet:string,chain:'base'|'arc'='base'){
 if(chain==='arc')return bridgeSourceBalance(chain,'0x3600000000000000000000000000000000000000',wallet)
 return bridgeSourceBalance('base','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',wallet)
}
async function bridgeSourceBalance(chain:keyof typeof EVM_CHAINS,token:string,wallet:string){
 const raw=await readEvmRpc(chain,'eth_call',[{to:token,data:'0x70a08231'+wallet.slice(2).padStart(64,'0')},'latest'])
 if(typeof raw!=='string'||!/^0x[0-9a-f]{64}$/i.test(raw))throw Object.assign(Error('Balance could not be verified. Please try again.'),{status:503})
 return BigInt(raw)
}
/** Server-only estimator for an already validated owned-wallet batch, including Arc. */
export async function estimateCircleOwnedEvmBatch(input:{chain:CircleGasStationEvmChain;userToken:string;walletId:string;walletAddress:string;callData:string}) {
 if(!/^0x[0-9a-f]+$/i.test(input.callData)||input.callData.length>60000)throw Error('Invalid batch')
 const simulate=await ownedBatchEstimator(input)
 return simulate(input.callData)
}
// One owner check per review. The closure is local to that request and wallet.
export async function ownedBatchEstimator(input:{chain:CircleGasStationEvmChain;userToken:string;walletId:string;walletAddress:string}) {
 if(!input.userToken||input.userToken.length>8000)throw Error('Unlock Pocket to estimate this bridge.')
 const owned=await readCircleUserWallet(input.userToken,input.chain,input.walletId)
 requireCircleGasStationEvmWallet({...input,wallets:owned?[owned]:[]})
 return verifiedEstimator(input)
}
function verifiedEstimator(input:Parameters<typeof ownedBatchEstimator>[0]){
 return async(callData:string)=>{
 if(!/^0x[0-9a-f]+$/i.test(callData)||callData.length>60000)throw Error('Invalid batch')
 const estimate=await circleJson<{high?:{networkFeeRaw?:string;networkFee?:string}}>('/v1/w3s/transactions/contractExecution/estimateFee',{method:'POST',userToken:input.userToken,apiKey:circleApiKey({chain:input.chain}),body:JSON.stringify({walletId:input.walletId,contractAddress:input.walletAddress,callData})})
 const fee=estimate.high?.networkFeeRaw||estimate.high?.networkFee
 if(!fee||!/^\d+(?:\.\d{1,18})?$/.test(fee))throw Error('Bridge fee is unavailable. Try again.')
 return fee
 }
}

export async function quoteCircleEvmBatchRecovery(input:import('./pocket/evm-bridge-reimbursement.js').EvmBridgeFeeBinding&{userToken:string;bridgeCallData:import('viem').Hex;providerExpiresAt:number}) {
 const {userToken,...binding}=input
 const chain=input.source as keyof typeof EVM_CHAINS
 if(!userToken||userToken.length>8000)throw Object.assign(Error('Unlock Pocket to quote this bridge.'),{status:409})
 const owned=await readCircleUserWallet(userToken,chain,input.walletId)
 requireCircleGasStationEvmWallet({chain,walletId:input.walletId,walletAddress:input.walletAddress,wallets:owned?[owned]:[]})
 const [rate,available]=await Promise.all([chain==='arc'?100_000_000n:readNativeUsdcRate(chain==='polygon'?'polygon':'ethereum',fetch,Date.now,input.asset),bridgeSourceBalance(chain,input.tokenAddress,input.walletAddress)])
 return quoteEvmBridgeFee(binding,async callData=>{
  const estimate=await circleJson<{high?:{networkFeeRaw?:string;networkFee?:string}}>('/v1/w3s/transactions/contractExecution/estimateFee',{method:'POST',userToken,apiKey:circleApiKey({chain}),body:JSON.stringify({walletId:input.walletId,contractAddress:input.walletAddress,callData})})
  const fee=estimate.high?.networkFeeRaw||estimate.high?.networkFee
  if(!fee)throw Error('Bridge fee is unavailable. Try again.')
  return fee
 },rate,Date.now(),available)
}

export async function quoteCircleEvmBridge(input:{ownerId:string;userToken:string;walletId:string;walletAddress:string;chain:keyof typeof EVM_CHAINS;destination:PocketBridgeNetwork;destinationAddress:string;amountUnits:string}) {
 const {ownerId,userToken,walletId,walletAddress,chain,destination,destinationAddress,amountUnits}=input
 if(!userToken||userToken.length>8000)throw Object.assign(Error('Unlock Pocket to quote this bridge.'),{status:409})
 const owned=await readCircleUserWallet(userToken,chain,walletId)
 requireCircleGasStationEvmWallet({chain,walletId,walletAddress,wallets:owned?[owned]:[]})
       const transferUnits = BigInt(amountUnits)
      if (transferUnits <= 0n) throw Error('Invalid bridge amount.')
      const destinationNetwork = destination as PocketBridgeNetwork
      const solana = destinationNetwork === 'solana' ? await solanaRecipient(destinationAddress) : null
      const quote = await readCctpForwardQuote(chain, destinationNetwork, transferUnits, solana?.needsSetup)
      const mintRecipient = destinationNetwork === 'solana'
        ? `0x${Buffer.from(solana!.ata.toBytes()).toString('hex')}`
        : cctpMintRecipient(destinationNetwork, destinationAddress)
      const hookData = solana ? cctpForwardHookForSolana(solana.wallet, solana.needsSetup) : CCTP_FORWARD_HOOK
      const tokenAddress = EVM_CHAINS[chain].tokenAddress
      const approveData = encodeFunctionData({
        abi: ERC20_APPROVE_ABI,
        functionName: 'approve',
        args: [CCTP_TOKEN_MESSENGER_V2, quote.totalUnits],
      })
      const burnData = encodeFunctionData({
        abi: CCTP_TOKEN_MESSENGER_ABI,
        functionName: 'depositForBurnWithHook',
        args: [
          quote.totalUnits,
          CCTP_DOMAIN[destinationNetwork],
          mintRecipient as `0x${string}`,
          tokenAddress,
          `0x${'0'.repeat(64)}`,
          quote.maxFeeUnits,
          quote.finalityThreshold,
          hookData as `0x${string}`,
        ],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: tokenAddress as `0x${string}`, value: 0n, data: approveData },
          { target: CCTP_TOKEN_MESSENGER_V2 as `0x${string}`, value: 0n, data: burnData },
        ]],
      })

 const [rate,available]=await Promise.all([chain==='arc'?100_000_000n:readNativeUsdcRate(chain==='polygon'?'polygon':'ethereum'),bridgeSourceBalance(chain,tokenAddress,walletAddress)])
 const priced=await quoteEvmBridgeFee({ownerId,walletId,walletAddress,source:chain,destination,destinationAddress,asset:'USDC',tokenAddress,amountUnits,bridgeDebitUnits:quote.totalUnits.toString(),bridgeCallData:batchCallData,providerExpiresAt:Date.now()+30000},async callData=>{
  const estimate=await circleJson<{high?:{networkFeeRaw?:string;networkFee?:string}}>('/v1/w3s/transactions/contractExecution/estimateFee',{method:'POST',userToken,apiKey:circleApiKey({chain}),body:JSON.stringify({walletId,contractAddress:walletAddress,callData})})
  const fee=estimate.high?.networkFeeRaw||estimate.high?.networkFee
  if(!fee)throw Error('Bridge fee is unavailable. Try again.')
  return fee
 },rate,Date.now(),available)
 return {source:chain,destination,amount:formatUnits(BigInt(amountUnits),6),receive:formatUnits(BigInt(amountUnits),6),fee:formatUnits(BigInt(priced.totalUnits)-BigInt(amountUnits),6),total:formatUnits(BigInt(priced.totalUnits),6),destinationAddress,expiresAt:priced.expiresAt,quoteToken:sealEvmBridgeFee(priced)}
}

export default async function handler(req: Request, res: Response) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' })
  }

  const { action, ...params } = (req.body ?? {}) as Record<string, string>
  if (!action) return res.status(400).json({ ok: false, error: 'Missing action' })

  try {
    if (/^(execute|signPayment|signOwnWalletBridge)/.test(action)) {
      const walletId = String(params.walletId ?? '').trim()
      const walletAddress = String(params.walletAddress ?? params.fromAddress ?? '').trim()
      const link = await findPaymentCircleLinkByWallet(walletId, walletAddress)
      const declaredPocketClient = req.headers['x-pocket-client'] === '1'
      if (declaredPocketClient || link || action === 'executeEvmBridge' || action === 'signOwnWalletBridge') {
        if (!link) return res.status(403).json({ ok: false, error: 'Reconnect your Pocket wallet before paying.' })
        const identity = await verifiedPrivyUser(req)
        if (identity.userId !== link.privyUserId) return res.status(403).json({ ok: false, error: 'This Pocket wallet belongs to a different signed-in account.' })
        if (await requiresPocketPaymentApproval(identity.userId, action, declaredPocketClient)) {
          const approved = await consumePocketPaymentApproval(String(req.headers['x-pocket-payment-approval'] ?? ''), identity.userId)
          if (!approved) return res.status(401).json({ ok: false, error: 'Approve this payment with fingerprint, face, or your Pocket PIN.' })
        }
      }
    }
    if (action === 'requestEmailOtp') {
      const { deviceId, email, chain } = params
      if (!deviceId || !email) return res.status(400).json({ ok: false, error: 'Missing deviceId or email' })
      if (deviceId.length > 256 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ ok: false, error: 'Enter a valid email address.' })
      }
      const data = await circleJson('/v1/w3s/users/email/token', {
        method: 'POST',
        apiKey: circleApiKey({ chain }),
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), deviceId, email }),
      })
      return res.json({ ok: true, ...data })
    }

    if (action === 'initializeUnifiedEvmUser') {
      const { userToken } = params
      if (!userToken) return res.status(400).json({ ok: false, error: 'Missing userToken' })
      const data = await circleJson('/v1/w3s/user/initialize', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ blockchain: 'BASE' }),
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          accountType: 'SCA',
          scaConfiguration: { scaCore: 'circle_6900_singleowner_v4' },
          blockchains: ['BASE', 'ARB', 'ARC', 'ETH', 'MATIC'],
          metadata: ['Base','Arbitrum','Arc','Ethereum','Polygon'].map(name=>({name:'Pocket '+name,refId:'pocket:canonical-evm:v1'})),
        }),
      })
      // Circle can finish the challenge before wallet-list reads catch up.
      // Persist only a session hash and timestamp, never the session token.
      if (hasRenderDurableStore()) await writeDurableJson(
        'pocket:initial-wallet-observation:v1:'+crypto.createHash('sha256').update(userToken).digest('hex'),
        { initializedAt: Date.now() },
      )
      return res.json({ ok: true, ...data })
    }

    if (action === 'refreshEmailSession') {
      const { userToken, refreshToken, deviceId, chain } = params
      if (!userToken || !refreshToken || !deviceId) {
        return res.status(400).json({ ok: false, error: 'Missing Circle wallet session credentials' })
      }
      if (userToken.length > 8_000 || refreshToken.length > 8_000 || deviceId.length > 256) {
        return res.status(400).json({ ok: false, error: 'Circle wallet session credentials are invalid' })
      }
      const data = await circleJson('/v1/w3s/users/token/refresh', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ chain }),
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          refreshToken,
          deviceId,
        }),
      })
      return res.json({ ok: true, ...data })
    }

    if(action==='readBusinessBaseWallet'||action==='prepareBusinessBaseWallet'||action==='enrollBusinessBaseWallet'){
      res.setHeader('Cache-Control','no-store')
      const {projectId,userToken}=params
      if(!projectId||typeof projectId!=='string'||projectId.length>80||
         crypto.createHash('sha256').update(projectId).digest('hex')!=='72f5f0a09478b00ca83e133140f30f76c2bd6e55f9f111b27674457124f1c79a'||
         process.env.POCKET_BUSINESS_WALLET_SETUP_DISABLED==='true'||(action!=='readBusinessBaseWallet'&&(!userToken||typeof userToken!=='string')))return res.status(403).json({ok:false,error:'Business wallet setup unavailable.'})
      try{
        const {prepareBusinessWallet,enrollBaseDestination,readBusinessWallet}=await import('./business-base-destination.js')
        if(action==='readBusinessBaseWallet')return res.json({ok:true,...await readBusinessWallet(req,projectId)})
        const result=await (action==='prepareBusinessBaseWallet'?prepareBusinessWallet:enrollBaseDestination)(req,projectId,userToken)
        return res.json({ok:true,...result})
      }catch{return res.status(409).json({ok:false,error:'Could not verify the business wallet.'})}
    }

    if (action === 'initializeUser') {
      const { userToken, blockchain, accountType } = params
      if (!userToken) return res.status(400).json({ ok: false, error: 'Missing userToken' })
      const data = await circleJson('/v1/w3s/user/initialize', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ blockchain }),
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          accountType: accountType || 'EOA',
          blockchains: [blockchain || solanaBlockchain()],
        }),
      })
      return res.json({ ok: true, ...data })
    }

    if(action==='inspectMarketSigner'||action==='prepareMarketSigner'){
      const {marketSetupRequest}=await import('./pocket/polymarket-setup.js')
      const key=(id:string)=>'pocket:polymarket:signer-setup:v1:'+id
      return marketSetupRequest(req,res,{
        ...(process.env.POCKET_PM_ORDERS==='enabled'&&{
          deviceOrders:process.env.POCKET_PM_DEVICE_ORDERS==='enabled',
          ...(process.env.POCKET_PM_DEVICE_ORDERS==='enabled'&&
            process.env.POLYMARKET_BUILDER_API_KEY?.trim()&&process.env.POLYMARKET_BUILDER_SECRET?.trim()&&
            process.env.POLYMARKET_BUILDER_PASSPHRASE?.trim()&&{
              walletPermissions:(await import('./pocket/polymarket-permission.js')).permissions
            }),
          originBlocked:async()=>(await import('./pocket/polymarket-origin.js')).originBlocked(),
          orderPolicy:async(request:typeof req,_owner:string,side:'BUY'|'SELL')=>{
            const {marketLocation,permitted}=await import('./pocket/polymarket-location.js')
            return permitted(marketLocation(request),side)
          }
        }),
        identity:async r=>(await verifiedPrivyUser(r)).userId,
        link:id=>readCircleLink(circleLinkKey(id,'base','payment')),
        inventory:token=>listCircleUserWallets(token,'base'),
        approve:consumePocketPaymentApproval,
        read:id=>readDurableJson<import('./pocket/polymarket-setup.js').Setup>(key(id)),
        save:(id,update)=>mutateDurableJson(key(id),update),
        create:(userToken,body)=>circleJson<{challengeId?:string}>('/v1/w3s/user/wallets',{
          method:'POST',userToken,apiKey:circleApiKey({blockchain:'MATIC'}),body:JSON.stringify(body),signal:AbortSignal.timeout(12000)}),
        status:(userToken,id)=>circleJson<{challenge?:{id?:string;type?:string;status?:string}}>('/v1/w3s/user/challenges/'+encodeURIComponent(id),{
          method:'GET',userToken,apiKey:circleApiKey({blockchain:'MATIC'}),signal:AbortSignal.timeout(8000)})
      })
    }

    if (action === 'createWallet') {
      const { userToken, blockchain, accountType, name, pocketSetupFor } = params
      if (!userToken) return res.status(400).json({ ok: false, error: 'Missing userToken' })
      let setupKey: string | undefined
      if (pocketSetupFor) {
        if (!['BASE', 'ARB'].includes(blockchain) || accountType !== 'SCA' || typeof pocketSetupFor !== 'string' || pocketSetupFor.length > 256) return res.status(400).json({ ok: false, error: 'Invalid wallet setup.' })
        const plan = missingPocketEvmWalletPlan(blockchain, pocketSetupFor, await listCircleUserWallets(userToken, 'base'))
        if (plan.walletReady) return res.json({ ok: true, walletReady: true })
        setupKey = plan.idempotencyKey
      }
      const data = await circleJson('/v1/w3s/user/wallets', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ blockchain }),
        body: JSON.stringify({
          idempotencyKey: setupKey || crypto.randomUUID(),
          accountType: accountType || 'EOA',
          blockchains: [blockchain || solanaBlockchain()],
          metadata: [{ name: name || 'Hash PayLink Solana' }],
        }),
      })
      return res.json({ ok: true, ...data })
    }

    if (action === 'prepareAdditionalPocketWallet') {
      res.setHeader('Cache-Control', 'no-store')
      const identity = await verifiedPrivyUser(req)
      const { userToken, chain } = params
      if (!userToken || userToken.length > 8000 || (chain !== 'ethereum' && chain !== 'polygon')) return res.status(400).json({ ok:false,error:'Invalid additional wallet setup.' })
      const {additionalAlignmentPlan}=await import('./pocket/wallet-additional-alignment.js')
      const {readAdditionalMigration,buildAdditionalMigration,saveAdditionalMigration,activateAdditionalMigration}=await import('./pocket/wallet-additional-migration.js')
      const {compareAndSetCircleLink}=await import('./privy-circle-link.js')
      const baseLink=await readCircleLink(circleLinkKey(identity.userId,'base','payment'))
      if(!baseLink)throw Error('Finish your Pocket wallet setup first.')
      const anchor=await readCircleUserWallet(userToken,'base',baseLink.circleWalletId)
      requireCircleGasStationEvmWallet({chain:'base',walletId:baseLink.circleWalletId,walletAddress:baseLink.circleWalletAddress,wallets:anchor?[anchor]:[]})
      const existingLink=await readCircleLink(circleLinkKey(identity.userId,chain,'payment'))
      const source=existingLink?await readCircleUserWallet(userToken,chain,existingLink.circleWalletId):null
      if(existingLink) {
        requireCircleGasStationEvmWallet({chain,walletId:existingLink.circleWalletId,walletAddress:existingLink.circleWalletAddress,wallets:source?[source]:[]})
        if(req.body?.receivingSetup===true)return res.json({ok:true,wallet:source})
        if(source!.address.toLowerCase()===anchor!.address.toLowerCase())return res.json({ok:true,wallet:source})
      }
      const inventory=await listCircleUserWallets(userToken,chain)
      // First-time linking must recover an owned original before considering
      // alignment. Older Pocket clients do not send receivingSetup during
      // startup; requiring it strands accounts with an existing Circle wallet.
      // The recovery helper rejects ambiguous history and replacement candidates.
      if(!existingLink){
        const {developerAdditionalWallet}=await import('./pocket/developer-wallet-recovery.js')
        const recovered=developerAdditionalWallet(inventory as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord[],chain,anchor as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord)
        if(recovered){
          requireCircleGasStationEvmWallet({chain,walletId:recovered.id,walletAddress:recovered.address,wallets:[recovered]})
          await compareAndSetCircleLink(circleLinkKey(identity.userId,chain),{privyUserId:identity.userId,email:identity.email,chain,purpose:'payment',circleWalletId:recovered.id,circleWalletAddress:recovered.address,circleBlockchain:recovered.blockchain,updatedAt:Date.now()})
          return res.json({ok:true,wallet:recovered})
        }
      }
      const alignment=additionalAlignmentPlan(anchor as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord,inventory as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord[],chain)
      if(alignment.request) {
        const data=await circleJson('/v1/w3s/user/wallets',{method:'POST',userToken,apiKey:circleApiKey({chain}),body:JSON.stringify(alignment.request)})
        return res.json({ok:true,...data})
      }
      const target=alignment.wallet!
      if(!existingLink) {
        if(inventory.some(w=>w.blockchain===target.blockchain && w.id!==target.id && !isMarketSigner(w) && !isEvmReplacementCandidate(w)))throw Error('Restore your existing wallet before changing this network.')
        await compareAndSetCircleLink(circleLinkKey(identity.userId,chain),{privyUserId:identity.userId,email:identity.email,chain,purpose:'payment',circleWalletId:target.id,circleWalletAddress:target.address,circleBlockchain:target.blockchain,updatedAt:Date.now()})
        return res.json({ok:true,wallet:target})
      }
      let plan=await readAdditionalMigration(identity.userId,chain)
      if(plan && (plan.rows[0]?.source.walletId!==existingLink.circleWalletId || plan.rows[0]?.target.walletId!==target.id || plan.anchor?.walletId!==anchor!.id))throw Error('Your existing wallet update needs review.')
      if(!plan || (plan.phase==='review' && !Object.keys(plan.transfers).length)) {
        const {readFreshMigrationUsdcUnits}=await import('./evm-balance.js')
        const units=await readFreshMigrationUsdcUnits(chain,existingLink.circleWalletAddress as Parameters<typeof readFreshMigrationUsdcUnits>[1])
        plan=await saveAdditionalMigration(buildAdditionalMigration(identity.userId,chain,existingLink,target,anchor as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord,units))
      }
      if(plan.rows[0].units==='0') {
        await activateAdditionalMigration(plan,userToken)
        return res.json({ok:true,wallet:target})
      }
      return res.json({ok:true,wallet:source,alignmentRequired:true})
    }

    if (action === 'restoreCheckoutWallet') {
      res.setHeader('Cache-Control','no-store')
      const identity=await verifiedPrivyUser(req)
      const {userToken,chain}=params
      if(!userToken||userToken.length>8000||!['base','arbitrum','arc','ethereum','polygon'].includes(chain))return res.status(400).json({ok:false,error:'Valid wallet details are required.'})
      const network=chain as CircleGasStationEvmChain
      const link=await readCircleLink(circleLinkKey(identity.userId,network,'payment'))
      const {readCheckoutWalletSession}=await import('./pocket/checkout-wallet-session.js')
      const wallet=await readCheckoutWalletSession({userId:identity.userId,chain:network,link,readOwnedWallet:async(n,id)=>await readCircleUserWallet(userToken,n,id) as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord|null})
      return res.json({ok:true,wallet})
    }

    if (action === 'restoreActivatedEvmWallets') {
      res.setHeader('Cache-Control', 'no-store')
      if (!/^Bearer .+/i.test(String(req.headers.authorization ?? ''))) return res.status(401).json({ ok: false, error: 'Sign in to restore your Pocket wallets.' })
      const identity = await verifiedPrivyUser(req)
      const { userToken } = params
      if (!userToken || userToken.length > 8_000) return res.status(400).json({ ok: false, error: 'A valid Circle wallet session is required.' })
      const { readPocketWalletUpdate } = await import('./pocket/wallet-update-state.js')
      const { restoreActivatedMigrationWallets } = await import('./pocket/wallet-migration-session.js')
      const record = await readPocketWalletUpdate(identity.userId)
      const links = await Promise.all((['base', 'arbitrum', 'arc'] as const).map(network => readCircleLink(circleLinkKey(identity.userId, network, 'payment'))))
      const wallets = await restoreActivatedMigrationWallets({ userId: identity.userId, record, links, readOwnedWallet: (network, id) => readCircleUserWallet(userToken, network, id) })
      return res.json({ ok: true, wallets })
    }

    if (action === 'prepareEvmReplacement' || action === 'alignEvmReplacement' || action === 'listEvmReplacement' || action === 'reviewEvmReplacement') {
      if (!/^Bearer .+/i.test(String(req.headers.authorization ?? ''))) return res.status(401).json({ ok: false, error: 'Sign in to prepare replacement wallets.' })
      const { userToken, attemptId, walletId, walletAddress } = params
      if (!userToken || !attemptId || !walletId || !walletAddress) return res.status(400).json({ ok: false, error: 'Missing replacement preparation details.' })
      let body: ReturnType<typeof replacementBatchRequest>
      try { body = replacementBatchRequest(attemptId) } catch { return res.status(400).json({ ok: false, error: 'Invalid replacement attempt ID.' }) }
      const identity = await verifiedPrivyUser(req)
      const link = await findPaymentCircleLinkByWallet(walletId, walletAddress)
      if (!link || link.privyUserId !== identity.userId || link.chain !== 'base') return res.status(403).json({ ok: false, error: 'Reconnect your current Pocket Base wallet first.' })
      const owned = await readCircleUserWallet(userToken, 'base', walletId)
      if (!owned || owned.state !== 'LIVE' || isEvmReplacementCandidate(owned) || owned.blockchain !== 'BASE' || owned.accountType !== 'SCA' || owned.address.toLowerCase() !== link.circleWalletAddress.toLowerCase()) return res.status(403).json({ ok: false, error: 'Circle could not verify the current wallet.' })
      if (action === 'listEvmReplacement' || action === 'reviewEvmReplacement' || action === 'alignEvmReplacement') {
        const records = await Promise.all([body.metadata[0].refId, replacementAlignmentRef(attemptId)].map(refId => circleJson<{ wallets: CircleUserWallet[] }>('/v1/w3s/wallets?pageSize=50&refId=' + encodeURIComponent(refId), {
          method: 'GET', userToken, apiKey: circleApiKey({ chain: 'base' }),
        })))
        const data = { wallets: records.flatMap(result => result.wallets ?? []) }
        if (action === 'alignEvmReplacement') {
          const request = replacementAlignmentRequest(data.wallets as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord[], attemptId)
          if (!request) return res.json({ ok: true, walletReady: true })
          const inventory = await listCircleUserWallets(userToken, 'base')
          if (!canAlignReplacementInventory(inventory as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord[])) return res.status(409).json({ ok: false, error: 'This wallet preparation needs a separate alignment review. Your current wallets are unchanged.' })
          const aligned = await circleJson('/v1/w3s/user/wallets', { method: 'POST', userToken, apiKey: circleApiKey({ chain: 'base' }), body: JSON.stringify(request) })
          return res.json({ ok: true, ...aligned })
        }
        if (action === 'reviewEvmReplacement') {
          const candidates = inspectEvmReplacement((data.wallets ?? []) as import('../src/lib/circleEvmWalletTopology.js').CircleEvmWalletRecord[], attemptId)
          if (candidates.status !== 'matching') return res.status(409).json({ ok: false, error: 'Verify all three replacement wallets before reviewing balances.' })
          const { readFreshMigrationUsdcUnits } = await import('./evm-balance.js')
          const { buildMigrationPlan, saveMigrationPlan, migrationNetworks, existingMigrationReview } = await import('./pocket/wallet-migration-plan.js')
          const {readDurableJson}=await import('./render-durable-store.js')
          const saved=await readDurableJson<import('./pocket/wallet-migration-plan.js').MigrationPlan>('pocket:wallet-migration-plan:v1:'+identity.userId)
          const resumed=existingMigrationReview(saved,identity.userId,attemptId,Object.values(candidates.wallets))
          if(resumed)return res.json({ok:true,...resumed})
          const links = {} as Record<'base' | 'arbitrum' | 'arc', import('./privy-circle-link.js').CircleLinkRecord | null>
          const units = {} as Record<'base' | 'arbitrum' | 'arc', bigint>
          const rows = await Promise.all(migrationNetworks.map(async network => {
            const source = await readCircleLink(circleLinkKey(identity.userId, network, 'payment'))
            links[network] = source
            // A missing source is unknown, never evidence of an empty wallet.
            if (!source) return { network, balance: null, status: 'unavailable' }
            if (source.privyUserId !== identity.userId || source.chain !== network || (source.purpose ?? 'payment') !== 'payment') throw new Error('Wallet review ownership mismatch.')
            try {
              const exact = await readFreshMigrationUsdcUnits(network, source.circleWalletAddress as `0x${string}`)
              units[network] = exact
              return { network, balance: Number(exact) / 1_000_000, amountUnits: exact.toString(), status: 'ok' }
            } catch { return { network, balance: null, status: 'unavailable' } }
          }))
          if (rows.every(row => row.status === 'ok')) {
            await saveMigrationPlan(buildMigrationPlan({ userId: identity.userId, attemptId, wallets: Object.values(candidates.wallets), links, units }))
          }
          return res.json({ ok: true, phase: 'review', rows, transferAvailable: false })
        }
        return res.json({ ok: true, wallets: data.wallets ?? [] })
      }
      const data = await circleJson('/v1/w3s/user/wallets', {
        method: 'POST', userToken, apiKey: circleApiKey({ chain: 'base' }), body: JSON.stringify(body),
      })
      return res.json({ ok: true, ...data })
    }

    if (action === 'createUnifiedEvmWallets') {
      const { userToken } = params
      if (!userToken) return res.status(400).json({ ok: false, error: 'Missing userToken' })
      const recent = hasRenderDurableStore() ? await readDurableJson<{initializedAt:number}>(
        'pocket:initial-wallet-observation:v1:'+crypto.createHash('sha256').update(userToken).digest('hex'),
      ) : undefined
      if (recent && Date.now()-recent.initializedAt < 10*60_000) {
        return res.status(409).json({ok:false,code:'WALLET_SETUP_RETRY',error:'Your wallets are still being prepared. Wait a moment, then retry Circle sign in.'})
      }
      // Released clients can request this fallback immediately after successful
      // initialization. Recheck ownership-scoped inventory before any creation.
      const inventory = await listCircleUserWallets(userToken, 'base')
      if (inventory.length >= 50 || inventory.some(wallet =>
        ['BASE', 'ARB', 'ARC', 'ETH', 'MATIC'].includes(wallet.blockchain)
        && !isEvmReplacementCandidate(wallet))) {
        return res.status(409).json({ ok: false, code: 'WALLET_SETUP_RETRY', error: 'Your existing wallets are being restored. Retry Circle sign in.' })
      }
      const data = await circleJson('/v1/w3s/user/wallets', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ blockchain: 'BASE' }),
        body: JSON.stringify({
          idempotencyKey: (() => { const hash=crypto.createHash('sha256').update('pocket-unified-create-v1:'+userToken).digest('hex'); return hash.slice(0,8)+'-'+hash.slice(8,12)+'-4'+hash.slice(13,16)+'-a'+hash.slice(17,20)+'-'+hash.slice(20,32) })(),
          accountType: 'SCA',
          scaConfiguration: { scaCore: 'circle_6900_singleowner_v4' },
          blockchains: ['BASE', 'ARB', 'ARC', 'ETH', 'MATIC'],
          metadata: ['Base','Arbitrum','Arc','Ethereum','Polygon'].map(name=>({name:'Pocket '+name,refId:'pocket:canonical-evm:v1'})),
        }),
      })
      return res.json({ ok: true, ...data })
    }

    if (action === 'listWallets') {
      const { userToken, chain } = params
      if (!userToken) return res.status(400).json({ ok: false, error: 'Missing userToken' })
      // Older installed clients must not discover candidates through normal recovery.
      const wallets = (await listCircleUserWallets(userToken, chain)).filter(wallet => !isMarketSigner(wallet) && !isEvmReplacementCandidate(wallet))
      const wallet = chain === 'base' || chain === 'arbitrum' || chain === 'arc' || chain === 'ethereum' || chain === 'polygon'
        ? evmWallet(wallets, chain)
        : solanaWallet(wallets)
      return res.json({ ok: true, wallets, wallet })
    }

    if (action === 'executeSolanaTransfer') {
      const { userToken, walletId, walletAddress, recipient, amount, idempotencyKey } = params
      if (!userToken || !walletId || !walletAddress || !recipient || !amount || !idempotencyKey) {
        return res.status(400).json({ ok: false, error: 'Missing transfer details or idempotency key.' })
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ ok: false, error: 'Invalid transfer idempotency key.' })
      let destinationAddress: string
      try {
        destinationAddress = new PublicKey(recipient).toBase58()
      } catch {
        return res.status(400).json({ ok: false, error: 'Enter a valid Solana recipient address.' })
      }
      const ownedWallet = await readCircleUserWallet(userToken, 'solana', walletId)
      const wallet = requireCircleSolanaGasStationWallet({
        walletId,
        walletAddress,
        wallets: ownedWallet ? [ownedWallet] : [],
      })
      const asset = baseStablecoin(params.asset)
      const transferAmount = normalizeSolanaUsdcAmount(amount)
      const data = await circleJson<{
        challengeId?: string
        id?: string
        transactionId?: string
        transaction?: Record<string, unknown>
      }>('/v1/w3s/user/transactions/transfer', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ chain: 'solana' }),
        body: JSON.stringify({
          idempotencyKey,
          walletId: wallet.id,
          destinationAddress,
          amounts: [transferAmount],
          feeLevel: 'HIGH',
          refId: 'hashpaylink-solana-withdraw',
          tokenAddress: asset === 'USDT' ? POCKET_USDT_ASSETS.solana.address : SOLANA_USDC_MINT,
          blockchain: 'SOL',
        }),
      })
      return res.json({ ok: true, ...data, approval: {asset} })
    }

    if (action === 'quoteEvmPayment' || action === 'quoteEvmSend') {
      const purpose = action === 'quoteEvmSend' ? 'wallet-send' as const : 'payment' as const
      const asset = baseStablecoin(params.asset)
      const { userToken, walletId, walletAddress, chain, recipient, totalUnits } = params
      if (!userToken || !walletId || !isAddress(walletAddress || '') || !isAddress(recipient || '') || !/^\d{1,78}$/.test(totalUnits || '') || BigInt(totalUnits) <= 0n || !['base','arbitrum','arc','ethereum','polygon'].includes(chain)) return res.status(400).json({ ok: false, error: 'Valid payment details are required.' })
      const network = chain as keyof typeof EVM_CHAINS
      const owned = await readCircleUserWallet(userToken, network, walletId)
      const wallet = requireCircleGasStationEvmWallet({ chain: network, walletId, walletAddress, wallets: owned ? [owned] : [] })
      const exempt = purpose === 'wallet-send' ? false : await verifiedPayoutExemption(params)
      paymentToken(chain as keyof typeof EVM_CHAINS, asset)
      const mode = params.feeMode === 'net' ? 'net' as const : 'gross' as const
      const rawBalance = await readEvmRpc(network, 'eth_call', [{ to: paymentToken(network, asset), data: '0x70a08231' + wallet.address.slice(2).padStart(64, '0') }, 'latest'])
      if (typeof rawBalance !== 'string' || !/^0x[0-9a-f]{64}$/i.test(rawBalance)) throw new Error('Balance could not be verified. Try again.')
      const available = BigInt(rawBalance)
      const binding: PaymentFeeBinding = { checkoutId:params.checkoutId, purpose, asset, chain, walletId, walletAddress, recipient, amountUnits: totalUnits, mode }
      const merchant=await assertMerchantFeeBinding(binding)
      const routing=checkoutRouting(binding,merchant,exempt)
      const checkBalance = (recovery: bigint) => paymentBalanceError(available, BigInt(totalUnits), recovery, mode, exempt || purpose === 'wallet-send', asset,routing)
      let recovery = 0n
      const initialBalanceError = checkBalance(recovery)
      if (initialBalanceError) return res.status(400).json(initialBalanceError)
      if (!exempt) {
        const rate = network === 'arc' ? 100_000_000n : await readNativeUsdcRate(network === 'polygon' ? 'polygon' : 'ethereum', fetch, Date.now, asset)
        // Estimate both transfers, then include the quoted recovery transfer amount.
        for (let pass = 0; pass < 2; pass++) {
          const fees = paymentFeeBreakdown(BigInt(totalUnits), recovery, mode, purpose === 'wallet-send',routing)
          const estimate = await circleJson<{ high?: { networkFeeRaw?: string; networkFee?: string } }>('/v1/w3s/transactions/contractExecution/estimateFee', {
            method: 'POST', userToken, apiKey: circleApiKey({ chain: network }),
            body: JSON.stringify({ walletId: wallet.id, contractAddress: wallet.address, callData: paymentCallData(network, recipient, fees.recipient, fees.platformFee, fees.networkFee, routing, asset) }),
          })
          const native = estimate.high?.networkFeeRaw || estimate.high?.networkFee
          if (!native) throw Object.assign(new Error('Network fee quote is unavailable. Try again.'), { status: 503 })
          const next = nativeFeeToUsdcUnits(native, rate)
          recovery = next > recovery ? next : recovery
          const balanceError = checkBalance(recovery)
          if (balanceError) return res.status(400).json(balanceError)
        }
      }

      return res.json({ ok: true, ...createPaymentFeeQuote(binding, recovery, exempt,Date.now(),undefined,merchant) })
    }

    if (action === 'executeEvmPayment' || action === 'executeEvmSend') {
      const purpose = action === 'executeEvmSend' ? 'wallet-send' as const : 'payment' as const
      const asset = baseStablecoin(params.asset)
      const { userToken, walletId, walletAddress, chain, recipient, totalUnits, idempotencyKey } = params
      if (!userToken || !walletId || !walletAddress || !chain || !recipient || !totalUnits || !idempotencyKey) {
        return res.status(400).json({ ok: false, error: 'Missing EVM withdrawal details or idempotency key.' })
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ ok: false, error: 'Invalid withdrawal idempotency key.' })
      if (chain !== 'base' && chain !== 'arbitrum' && chain !== 'arc' && chain !== 'ethereum' && chain !== 'polygon') {
        return res.status(400).json({ ok: false, error: 'Unsupported EVM email wallet chain' })
      }
      if (!isAddress(walletAddress) || !isAddress(recipient)) {
        return res.status(400).json({ ok: false, error: 'Invalid EVM wallet or recipient address' })
      }

      paymentToken(chain as keyof typeof EVM_CHAINS, asset)
      const mode = params.feeMode === 'net' ? 'net' as const : 'gross' as const
      let quote
      try { quote = verifyPaymentFeeQuote(params.feeQuoteToken, { checkoutId:params.checkoutId, purpose, asset, chain, walletId, walletAddress, recipient, amountUnits: totalUnits, mode }) }
      catch (error) { return res.status(409).json({ ok: false, code: 'PAYMENT_QUOTE_REQUIRED', error: error instanceof Error ? error.message : 'Refresh the payment quote.' }) }
      if (quote.exemption === 'verified-payout') await verifiedPayoutExemption({ ...params, feeBps: '0' },true,false)
      const rawBalance = await readEvmRpc(chain, 'eth_call', [{ to: paymentToken(chain, asset), data: '0x70a08231' + walletAddress.slice(2).padStart(64, '0') }, 'latest'])
      if (typeof rawBalance !== 'string' || !/^0x[0-9a-f]{64}$/i.test(rawBalance)) throw new Error('Balance could not be verified. Try again.')
      if (BigInt(rawBalance) < BigInt(quote.totalUnits)) return res.status(400).json({ ok: false, error: `Insufficient ${asset} to cover the amount and fees. Try a lower amount.` })
      await assertMerchantFeeBinding(quote)
      if((quote.checkoutId?.startsWith('chk_')||quote.checkoutId?.startsWith('pos_'))&&quote.exemption!=='verified-payout'){
        const owned=await readCircleUserWallet(userToken,chain, walletId)
        const link=await findPaymentCircleLinkByWallet(walletId,walletAddress)
        if(!owned?.address||owned.address.toLowerCase()!==walletAddress.toLowerCase()||!link?.privyUserId)throw Object.assign(Error('Use your verified Pocket payment wallet.'),{status:403})
        if(quote.checkoutId.startsWith('pos_'))await (await import('./qr-purchase-allowance.js')).reserveQrFeeAllowance(link.privyUserId,quote)
        else await (await import('./checkout-wallet-allowance.js')).checkCheckoutWalletAllowance(link.privyUserId,{id:quote.checkoutId,network:chain,asset,amount:formatUnits(BigInt(quote.amountUnits),6),recipient,payer:walletAddress},false)
      }
      await rememberMerchantFeeQuote(params.feeQuoteToken,quote)
      const batchCallData = paymentCallData(chain, recipient, BigInt(quote.recipientUnits), BigInt(quote.platformFeeUnits), BigInt(quote.networkFeeUnits), quote, asset)

      if (quote.exemption === 'verified-payout') await verifiedPayoutExemption({ ...params, feeBps: '0' },false)
      let paymentIdempotencyKey=quote.checkoutId?.startsWith('pos_')?quote.id:idempotencyKey
      if(quote.exemption==='verified-payout'){
        const {getPaycrestPosOrder}=await import('./paycrest-pos.js')
        const order=await getPaycrestPosOrder(params.payoutIntentId)
        if(order?.source==='hosted-checkout'){
          const {checkoutPaymentExecutionKey}=await import('./checkout-buyer-allowance.js')
          paymentIdempotencyKey=checkoutPaymentExecutionKey(walletId,order)
        }
      }
      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain,
        idempotencyKey:paymentIdempotencyKey,
        refId: purpose==='wallet-send'&&chain==='base'&&!quote.checkoutId&&quote.exemption==='none'
          ? (await import('./pocket/direct-send-notice.js')).directSendRef(walletId,asset,recipient,quote.recipientUnits)
          : `hashpaylink-${chain}`,
        callData: batchCallData,
      })
      return res.json({ ok: true, ...data, approval: { amount: formatUnits(BigInt(quote.recipientUnits), 6), total: formatUnits(BigInt(quote.totalUnits), 6), asset } })
    }

    if (action === 'executeEvmWithdraw') {
      const { userToken, walletId, walletAddress, chain, recipient, totalUnits, idempotencyKey } = params
      if (!userToken || !walletId || !walletAddress || !chain || !recipient || !totalUnits || !idempotencyKey) {
        return res.status(400).json({ ok: false, error: 'Missing userToken, walletId, walletAddress, chain, recipient, totalUnits, or idempotencyKey' })
      }
      if (chain !== 'base' && chain !== 'arbitrum' && chain !== 'arc' && chain !== 'ethereum' && chain !== 'polygon') {
        return res.status(400).json({ ok: false, error: 'Unsupported EVM withdraw chain' })
      }
      if (!isAddress(walletAddress) || !isAddress(recipient)) {
        return res.status(400).json({ ok: false, error: 'Invalid EVM wallet or recipient address' })
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
        return res.status(400).json({ ok: false, error: 'Invalid withdrawal idempotency key.' })
      }

      const total = BigInt(totalUnits)
      if (total <= 0n) {
        return res.status(400).json({ ok: false, error: 'Invalid withdraw amount' })
      }

      const asset = baseStablecoin(params.asset)
      const tokenAddress = paymentToken(chain, asset)
      const transferCallData = encodeFunctionData({
        abi: ERC20_TRANSFER_ABI,
        functionName: 'transfer',
        args: [recipient as `0x${string}`, total],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: tokenAddress as `0x${string}`, value: 0n, data: transferCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain,
        refId: `hashpaylink-${chain}-withdraw`,
        callData: batchCallData,
        idempotencyKey,
      })
      return res.json({ ok: true, ...data, approval: { amount: formatUnits(total, 6), total: formatUnits(total, 6), asset } })
    }

    if (action === 'recoverEvmBridge') {
      const {userToken,walletId,walletAddress,chain,idempotencyKey}=params
      if(!['base','arbitrum','arc','ethereum','polygon'].includes(chain)||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey||''))return res.status(400).json({ok:false,error:'Invalid bridge recovery request.'})
      const identity=await verifiedPrivyUser(req),link=await findPaymentCircleLinkByWallet(walletId,walletAddress)
      if(!link||link.privyUserId!==identity.userId)return res.status(403).json({ok:false,error:'Reconnect your Pocket wallet.'})
      const managed=await (await import('./pocket/direct-cctp-reservation.js')).recoverDirectCctpReservation({ownerId:identity.userId,source:chain,walletId,walletAddress,id:idempotencyKey},userToken)
      if(managed)return res.json({ok:true,...managed})
      const challengeId=await recoverCircleNativeSendChallenge({chain:chain as CircleGasStationEvmChain,userToken,walletId,walletAddress,refId:'pocket:bridge:'+idempotencyKey})
      return res.json({ok:true,managed:false,challengeId})
    }
    if (action === 'executeEvmBridge') {
      const { userToken, walletId, walletAddress, chain, destination, destinationAddress, amountUnits, idempotencyKey } = params
      if (!userToken || !walletId || !walletAddress || !chain || !destination || !destinationAddress || !amountUnits) {
        return res.status(400).json({ ok: false, error: 'Missing bridge parameters' })
      }
      if (idempotencyKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) return res.status(400).json({ ok: false, error: 'Invalid bridge idempotency key.' })
      if ((chain !== 'base' && chain !== 'arbitrum' && chain !== 'arc' && chain !== 'ethereum' && chain !== 'polygon') || (destination !== 'base' && destination !== 'arbitrum' && destination !== 'arc' && destination !== 'solana' && destination !== 'ethereum' && destination !== 'polygon') || chain === destination) {
        return res.status(400).json({ ok: false, error: 'Unsupported mainnet bridge route' })
      }
      if (!isAddress(walletAddress) || (destination !== 'solana' && !isAddress(destinationAddress))) {
        return res.status(400).json({ ok: false, error: 'Invalid bridge wallet address' })
      }
      const ownedWallets = await listCircleUserWallets(userToken, chain)
      if (!ownedWallets.some(wallet => (destination==='solana'?wallet.address===destinationAddress:wallet.address.toLowerCase()===destinationAddress.toLowerCase()) && wallet.blockchain === (destination === 'solana' ? 'SOL' : EVM_CHAINS[destination as keyof typeof EVM_CHAINS].blockchain))) {
        return res.status(403).json({ ok: false, error: 'Bridge destination must be one of your Circle Pocket wallets' })
      }
      const identity=await verifiedPrivyUser(req)
      const approved=openEvmBridgeFee(params.quoteToken,{ownerId:identity.userId,walletId,walletAddress,source:chain,destination,destinationAddress,asset:'USDC',tokenAddress:EVM_CHAINS[chain].tokenAddress,amountUnits})
      const balanceHex=await readEvmRpc(chain,'eth_call',[{to:EVM_CHAINS[chain].tokenAddress,data:'0x70a08231'+walletAddress.slice(2).padStart(64,'0')},'latest'])
      if(typeof balanceHex!=='string'||!/^0x[0-9a-f]{64}$/i.test(balanceHex))throw Error('Balance could not be verified.')
      if(BigInt(balanceHex)<BigInt(approved.totalUnits))return res.status(409).json({ok:false,error:'Insufficient USDC for the bridge and fee.'})
      const batchCallData=approved.callData
      const directBinding={ownerId:identity.userId,source:chain,walletId,walletAddress,id:idempotencyKey}
      const directAdapter=await import('./pocket/direct-cctp-reservation.js')
      const existingManaged=idempotencyKey&&await directAdapter.hasDirectCctpReservation(directBinding)
      if(process.env.POCKET_DIRECT_CCTP_RESERVATIONS_ENABLED==='true'||existingManaged){
        if(params.reservationVersion!=='1'||!idempotencyKey)return res.status(409).json({ok:false,error:'Update Pocket before starting this bridge.'})
        const {createDirectCctpReservations,directCctpState}=directAdapter
        if(params.purpose!==undefined&&params.purpose!=='cash')return res.status(400).json({ok:false,error:'Invalid bridge purpose.'})
        const saved=await createDirectCctpReservations().execute({ownerId:identity.userId,source:chain,walletId,walletAddress,id:idempotencyKey},approved,userToken,params.purpose as 'cash'|undefined)
        return res.json({ok:true,...directCctpState(saved)})
      }
      // Rollback must not route around an outstanding managed reservation.
      const pendingManaged=await directAdapter.listDirectCctpPending(identity.userId)
      if(pendingManaged.some(row=>!row.reservationReleased&&row.source===chain&&row.walletAddress.toLowerCase()===walletAddress.toLowerCase()))return res.status(409).json({ok:false,error:'Your previous bridge is still being confirmed. Check Activity.'})
      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain,
        refId: idempotencyKey ? `pocket:bridge:${idempotencyKey}` : `circle-pocket-${chain}-to-${destination}`,
        idempotencyKey,
        callData: batchCallData,
      })
      return res.json({ ok: true, ...data })
    }

    // Legacy vault calls require independently verified mainnet deployments.
    if (['executeArcStream', 'executeArcCheckpointVault', 'executeArcCheckpointRefund', 'executeArcArenaJoin', 'executeArcArenaRefund'].includes(action)) {
      return res.status(503).json({ ok: false, error: 'This Arc contract feature is awaiting its verified mainnet deployment.' })
    }
    if (action === 'executeArcStream') {
      const { userToken, walletId, walletAddress, factoryAddress, recipient, amountUnits, startTime, endTime, salt, predictedVault } = params
      if (!userToken || !walletId || !walletAddress || !factoryAddress || !recipient || !amountUnits || !startTime || !endTime || !salt || !predictedVault) {
        return res.status(400).json({ ok: false, error: 'Missing Arc stream parameters' })
      }
      if (!isAddress(walletAddress) || !isAddress(factoryAddress) || !isAddress(recipient) || !isAddress(predictedVault) || !isBytes32(salt)) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc stream address or salt' })
      }
      const totalAmount = BigInt(amountUnits)
      const start = BigInt(startTime)
      const end = BigInt(endTime)
      if (totalAmount <= 0n || end <= start) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc stream amount or duration' })
      }

      const tokenAddress = EVM_CHAINS.arc.tokenAddress
      const fundCallData = encodeFunctionData({
        abi: ERC20_TRANSFER_ABI,
        functionName: 'transfer',
        args: [predictedVault as `0x${string}`, totalAmount],
      })
      const createCallData = encodeFunctionData({
        abi: STREAM_FACTORY_ABI,
        functionName: 'createStream',
        args: [recipient as `0x${string}`, totalAmount, start, end, salt],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: tokenAddress as `0x${string}`, value: 0n, data: fundCallData },
          { target: factoryAddress as `0x${string}`, value: 0n, data: createCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain: 'arc',
        refId: 'hashpaylink-arc-streampay',
        callData: batchCallData,
      })
      return res.json({ ok: true, vault: predictedVault, ...data })
    }

    if (action === 'executeArcCheckpointVault') {
      const { userToken, walletId, walletAddress, factoryAddress, recipient, amountUnits, contentId, salt, predictedVault } = params
      if (!userToken || !walletId || !walletAddress || !factoryAddress || !recipient || !amountUnits || !contentId || !salt || !predictedVault) {
        return res.status(400).json({ ok: false, error: 'Missing Arc checkpoint escrow parameters' })
      }
      if (!isAddress(walletAddress) || !isAddress(factoryAddress) || !isAddress(recipient) || !isAddress(predictedVault) || !isBytes32(contentId) || !isBytes32(salt)) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc checkpoint escrow address, content ID, or salt' })
      }
      const totalAmount = BigInt(amountUnits)
      if (totalAmount <= 0n) {
        return res.status(400).json({ ok: false, error: 'Invalid checkpoint escrow amount' })
      }

      const tokenAddress = EVM_CHAINS.arc.tokenAddress
      const fundCallData = encodeFunctionData({
        abi: ERC20_TRANSFER_ABI,
        functionName: 'transfer',
        args: [predictedVault as `0x${string}`, totalAmount],
      })
      const createCallData = encodeFunctionData({
        abi: CHECKPOINT_FACTORY_ABI,
        functionName: 'createCheckpointVault',
        args: [recipient as `0x${string}`, contentId as `0x${string}`, totalAmount, salt as `0x${string}`],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: factoryAddress as `0x${string}`, value: 0n, data: createCallData },
          { target: tokenAddress as `0x${string}`, value: 0n, data: fundCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain: 'arc',
        refId: 'hashpaystream-arc-checkpoint-escrow',
        callData: batchCallData,
      })
      return res.json({ ok: true, vault: predictedVault, ...data })
    }

    if (action === 'executeArcCheckpointRefund') {
      const { userToken, walletId, walletAddress, vaultAddress } = params
      if (!userToken || !walletId || !walletAddress || !vaultAddress) {
        return res.status(400).json({ ok: false, error: 'Missing Arc checkpoint refund parameters' })
      }
      if (!isAddress(walletAddress) || !isAddress(vaultAddress)) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc checkpoint wallet or vault address' })
      }

      const refundCallData = encodeFunctionData({
        abi: CHECKPOINT_VAULT_ABI,
        functionName: 'refund',
        args: [],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: vaultAddress as `0x${string}`, value: 0n, data: refundCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain: 'arc',
        refId: 'hashpaystream-arc-checkpoint-refund',
        callData: batchCallData,
      })
      return res.json({ ok: true, vaultAddress, ...data })
    }

    if (action === 'executeArcArenaJoin') {
      const { userToken, walletId, walletAddress, escrowAddress, entryUnits } = params
      if (!userToken || !walletId || !walletAddress || !escrowAddress || !entryUnits) {
        return res.status(400).json({ ok: false, error: 'Missing Arc Arena join parameters' })
      }
      if (!isAddress(walletAddress) || !isAddress(escrowAddress)) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc Arena wallet or escrow address' })
      }

      const entryAmount = BigInt(entryUnits)
      if (entryAmount <= 0n) {
        return res.status(400).json({ ok: false, error: 'Invalid Arena entry amount' })
      }

      const tokenAddress = EVM_CHAINS.arc.tokenAddress
      const fundCallData = encodeFunctionData({
        abi: ERC20_TRANSFER_ABI,
        functionName: 'transfer',
        args: [escrowAddress as `0x${string}`, entryAmount],
      })
      const joinCallData = encodeFunctionData({
        abi: ARENA_ESCROW_ABI,
        functionName: 'join',
        args: [],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: tokenAddress as `0x${string}`, value: 0n, data: fundCallData },
          { target: escrowAddress as `0x${string}`, value: 0n, data: joinCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain: 'arc',
        refId: 'hashpaylink-arc-arena-join',
        callData: batchCallData,
      })
      return res.json({ ok: true, escrowAddress, ...data })
    }

    if (action === 'executeArcArenaRefund') {
      const { userToken, walletId, walletAddress, escrowAddress } = params
      if (!userToken || !walletId || !walletAddress || !escrowAddress) {
        return res.status(400).json({ ok: false, error: 'Missing Arc Arena refund parameters' })
      }
      if (!isAddress(walletAddress) || !isAddress(escrowAddress)) {
        return res.status(400).json({ ok: false, error: 'Invalid Arc Arena wallet or escrow address' })
      }

      const refundCallData = encodeFunctionData({
        abi: ARENA_ESCROW_ABI,
        functionName: 'refund',
        args: [],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: escrowAddress as `0x${string}`, value: 0n, data: refundCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain: 'arc',
        refId: 'hashpaylink-arc-arena-refund',
        callData: batchCallData,
      })
      return res.json({ ok: true, escrowAddress, ...data })
    }

    if (action === 'deployEvmWallet') {
      const { userToken, walletId, walletAddress, chain } = params
      if (!userToken || !walletId || !walletAddress || !chain) {
        return res.status(400).json({ ok: false, error: 'Missing userToken, walletId, walletAddress, or chain' })
      }
      if (chain !== 'base' && chain !== 'arbitrum' && chain !== 'arc' && chain !== 'ethereum' && chain !== 'polygon') {
        return res.status(400).json({ ok: false, error: 'Unsupported EVM email wallet chain' })
      }
      if (!isAddress(walletAddress)) {
        return res.status(400).json({ ok: false, error: 'Invalid EVM wallet address' })
      }

      const tokenAddress = EVM_CHAINS[chain].tokenAddress
      const selfTransferCallData = encodeFunctionData({
        abi: ERC20_TRANSFER_ABI,
        functionName: 'transfer',
        args: [walletAddress as `0x${string}`, 0n],
      })
      const batchCallData = encodeFunctionData({
        abi: SMART_WALLET_BATCH_ABI,
        functionName: 'executeBatch',
        args: [[
          { target: tokenAddress as `0x${string}`, value: 0n, data: selfTransferCallData },
        ]],
      })

      const data = await createCircleGasStationEvmChallenge({
        userToken,
        walletId,
        walletAddress,
        chain,
        refId: `hashpaylink-${chain}-wallet-activate`,
        callData: batchCallData,
      })
      return res.json({ ok: true, ...data })
    }

    if (action === 'getTransaction') {
      const { userToken, transactionId, chain } = params
      if (!userToken || !transactionId) return res.status(400).json({ ok: false, error: 'Missing userToken or transactionId' })
      const data = await circleJson<{ transaction?: Record<string, unknown> }>(`/v1/w3s/transactions/${encodeURIComponent(transactionId)}`, {
        method: 'GET',
        userToken,
        apiKey: circleApiKey({ chain }),
        headers: { accept: 'application/json' },
      })
      return res.json({ ok: true, transaction: data.transaction ?? data })
    }

    if (action === 'getChallenge') {
      const { userToken, challengeId, chain } = params
      if (!userToken || !challengeId) return res.status(400).json({ ok: false, error: 'Missing userToken or challengeId' })
      const data = await circleJson<{ challenge?: Record<string, unknown> }>(`/v1/w3s/user/challenges/${encodeURIComponent(challengeId)}`, {
        method: 'GET',
        userToken,
        apiKey: circleApiKey({ chain }),
        headers: { accept: 'application/json' },
      })
      return res.json({ ok: true, challenge: data.challenge ?? data })
    }

    if (action === 'signTypedData') {
      const { userToken, walletId, data: typedData, memo, chain } = params
      if (!userToken || !walletId || !typedData) {
        return res.status(400).json({ ok: false, error: 'Missing userToken, walletId, or typed data' })
      }
      const result = await circleJson('/v1/w3s/user/sign/typedData', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey({ chain }),
        body: JSON.stringify({
          walletId,
          data: typedData,
          memo: memo || 'Hash PayLink typed-data signature',
        }),
      })
      return res.json({ ok: true, ...result })
    }

    if (action === 'signOwnWalletBridge' && params.asset !== 'USDT' && !params.bridgeId) {
      const { validatePocketSolanaBridgeSigning } = await import('./pocket/solana-cctp-relay.js')
      await validatePocketSolanaBridgeSigning(req, params)
    }
    if (action === 'signPayment' || action === 'signOwnWalletBridge') {
      const { userToken, walletId, rawTransaction, memo } = params
      if (!userToken || !walletId || !rawTransaction) {
        return res.status(400).json({ ok: false, error: 'Missing userToken, walletId, or rawTransaction' })
      }
      await verifyCircleSolanaSigningWallet({userToken, walletId, walletAddress: params.walletAddress})
      const sign = () => circleJson('/v1/w3s/user/sign/transaction', {
        method: 'POST',
        userToken,
        apiKey: circleApiKey(),
        body: JSON.stringify({
          walletId,
          rawTransaction,
          memo: action === 'signOwnWalletBridge' && params.asset === 'USDT' ? 'Pocket USDT bridge on Solana' : memo || 'Hash PayLink USDC payment on Solana',
        }),
      })
      const data = action === 'signOwnWalletBridge' && (params.asset === 'USDT' || !!params.bridgeId)
        ? await (await import('./pocket/solana-usdt-bridge-signing.js')).authorizePocketSolanaUsdtBridge(req, params, async () => String((await sign()).challengeId || ''))
        : await sign()
      if (!data.challengeId) {
        console.error('[circle-solana-email] Missing signing challenge', {
          walletId,
          keys: Object.keys(data),
        })
      }
      return res.json({ ok: true, ...data })
    }

    return res.status(400).json({ ok: false, error: `Unknown action: ${action}` })
  } catch (err) {
    console.error('[circle-solana-email] Action failed', {
      action,
      chain: params.chain,
      blockchain: params.blockchain,
      message: err instanceof Error ? err.message : String(err),
    })
    return circleError(res, err)
  }
}

function normalizeSolanaUsdcAmount(value: string | undefined) {
  const match = String(value ?? '').trim().match(/^(\d+)(?:\.(\d{0,6})?)?$/)
  if (!match) throw Object.assign(new Error('Enter a valid USDC amount with up to 6 decimals.'), { status: 400 })
  const whole = BigInt(match[1])
  const fractionText = (match[2] ?? '').replace(/0+$/, '')
  if (whole === 0n && !/[1-9]/.test(fractionText)) {
    throw Object.assign(new Error('USDC amount must be greater than zero.'), { status: 400 })
  }
  return fractionText ? `${whole}.${fractionText}` : whole.toString()
}

// Read-only recovery after the client closes before reporting its challenge.
export async function findGatewayDepositTransactions(chain:'base'|'arc',walletId:string,refId:string){
 const query=new URLSearchParams({walletIds:walletId,refId,includeAll:'true',pageSize:'2'})
 const result=await circleJson<{transactions?:Record<string,unknown>[]}>('/v1/w3s/transactions?'+query,
   {method:'GET',apiKey:circleApiKey({chain}),signal:AbortSignal.timeout(6000)})
 return result.transactions
}

export async function readCircleEvmChallenge(input: { stockCheck?: boolean; depositCheck?: boolean; depositRef?: string; chain: CircleGasStationEvmChain; userToken: string; walletId: string; walletAddress: string; challengeId: string }) {
  // For an existing deposit the challenge ID came from the owner's stored row.
  // Both reads use the user's Circle token. Check ownership before using the result.
  const readWallet = async () => {
    const owned = await readCircleUserWallet(input.userToken, input.chain, input.walletId)
    requireCircleGasStationEvmWallet({ chain: input.chain, walletId: input.walletId, walletAddress: input.walletAddress, wallets: owned ? [owned] : [] })
  }
  const readChallenge = () => circleJson<{ challenge?: Record<string, unknown> }>('/v1/w3s/user/challenges/' + encodeURIComponent(input.challengeId), { method: 'GET', userToken: input.userToken, apiKey: circleApiKey({ chain: input.chain }) })
  const response = input.depositCheck
    ? (await Promise.all([readWallet(), readChallenge()]))[1]
    : await readWallet().then(readChallenge)
  const challenge = response.challenge
  if (!challenge) return { status: 'pending' as const }
  const ids = challenge.correlationIds
  if(input.depositCheck&&((challenge.id!=null&&challenge.id!==input.challengeId)||
    (ids!=null&&(!Array.isArray(ids)||ids.length>1||(ids.length===1&&(typeof ids[0]!=='string'||!ids[0]))))))return {status:'pending' as const}
  const transactionId = Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : ''
  if (!transactionId) {
    if(input.depositCheck&&challenge.id!==input.challengeId)return {status:'pending' as const}
    const state = String(challenge.status ?? challenge.state ?? '').toUpperCase()
    if (['FAILED', 'EXPIRED', 'CANCELLED', 'CANCELED'].includes(state)) return { status: 'failed' as const, notSubmitted: true, approvalOutcome: ['CANCELLED', 'CANCELED'].includes(state) ? 'cancelled' as const : state === 'EXPIRED' ? 'expired' as const : 'rejected' as const }
    return { status: state === 'PENDING' ? 'awaiting_approval' as const : 'pending' as const }
  }
  const data = await circleJson<{ transaction?: Record<string, unknown> }>('/v1/w3s/transactions/' + encodeURIComponent(transactionId), { method: 'GET', userToken: input.userToken, apiKey: circleApiKey({ chain: input.chain }) })
  const tx = data.transaction
  if (!tx || tx.walletId !== input.walletId || tx.blockchain !== EVM_CHAINS[input.chain].blockchain) return { status: 'pending' as const }
  // A cancelled challenge can still have a correlated transaction. Its
  // terminal state must match this deposit before releasing the reservation.
  if(input.depositCheck&&challenge.id===input.challengeId&&tx.id===transactionId&&(tx.txHash==null||tx.txHash==='')&&
     tx.operation==='CONTRACT_EXECUTION'&&tx.refId===input.depositRef&&!!input.depositRef&&
     (!tx.sourceAddress||String(tx.sourceAddress).toLowerCase()===input.walletAddress.toLowerCase())&&
     ['FAILED','DENIED','CANCELLED'].includes(String(tx.state))){
    return {status:'failed' as const,notSubmitted:true as const,approvalOutcome:challenge.status==='EXPIRED'?'expired' as const:tx.state==='CANCELLED'?'cancelled' as const:'rejected' as const}
  }
  if(input.stockCheck&&input.chain==='base'&&Array.isArray(ids)&&ids.length===1&&tx.id===transactionId&&
     (!challenge.id||challenge.id===input.challengeId)&&(tx.txHash==null||tx.txHash==='')&&String(tx.state??tx.status).toUpperCase()==='FAILED'){
    return {status:'failed' as const,stockFailure:true as const}
  }
  if (String(tx.state ?? tx.status).toUpperCase() === 'FAILED') return { status: 'failed' as const, txHash: typeof tx.txHash === 'string' ? tx.txHash : undefined }
  return { status: 'pending' as const, txHash: typeof tx.txHash === 'string' ? tx.txHash : undefined }
}

export async function readCircleArcSwapChallenge(input: { userToken: string; walletId: string; walletAddress: string; challengeId: string }) {
  return readCircleEvmChallenge({ ...input, chain: 'arc' })
}

// Internal migration transport. HTTP callers cannot supply these paths.
export async function circleMigrationRequest<T extends Record<string, unknown>>(userToken: string, chain: CircleGasStationEvmChain, path: string, body?: Record<string, unknown>) {
  if (!userToken || userToken.length > 8_000 || !path.startsWith('/v1/w3s/')) throw new Error('Invalid migration provider request.')
  return circleJson<T>(path, { migrationInternal:true, method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000), userToken, apiKey: circleApiKey({chain}), ...(body ? {body: JSON.stringify(body)} : {}) })
}

/** Native transfer estimates use the same owned SCA and ordinary mutation boundary as stablecoin sends. */
export async function estimateCircleNativeSend(input: {chain: Exclude<CircleGasStationEvmChain,'arc'>;userToken:string;walletId:string;walletAddress:string;callData:string}) {
  if(!input.userToken||input.userToken.length>8000)throw Object.assign(Error('Unlock your wallet to continue.'),{status:409})
  const owned=await readCircleUserWallet(input.userToken,input.chain,input.walletId)
  requireCircleGasStationEvmWallet({...input,wallets:owned?[owned]:[]})
  const estimate=await circleJson<{high?:{networkFeeRaw?:string;networkFee?:string}}>('/v1/w3s/transactions/contractExecution/estimateFee',{method:'POST',userToken:input.userToken,apiKey:circleApiKey({chain:input.chain}),body:JSON.stringify({walletId:input.walletId,contractAddress:input.walletAddress,callData:input.callData})})
  const fee=estimate.high?.networkFeeRaw||estimate.high?.networkFee
  if(!fee)throw Error('Network fee unavailable.')
  return fee
}

export async function createCircleNativeSolanaChallenge(input:{userToken:string;walletId:string;walletAddress:string;rawTransaction:string;purpose?:'swap'|'prediction'|'prediction-sale'|'prediction-withdrawal'}) {
  await verifyCircleSolanaSigningWallet(input)
  const memo = input.purpose === 'prediction-withdrawal' ? 'Pocket prediction withdrawal' : input.purpose === 'prediction-sale' ? 'Pocket prediction sale' : input.purpose === 'prediction' ? 'Pocket prediction' : input.purpose === 'swap' ? 'Pocket Solana swap' : 'Pocket SOL transfer'
  return circleJson<{challengeId?:string}>('/v1/w3s/user/sign/transaction',{method:'POST',userToken:input.userToken,apiKey:circleApiKey(),body:JSON.stringify({walletId:input.walletId,rawTransaction:input.rawTransaction,memo})})
}

/** Recover only a unique server-issued transfer reference, without creating another challenge. */
export async function recoverCircleNativeSendChallenge(input:{chain:CircleGasStationEvmChain;userToken:string;walletId:string;walletAddress:string;refId:string}) {
  const validReference=validNativeSendReference(input.chain,input.refId)
  if(!input.userToken||input.userToken.length>8000||!validReference)throw Error('Invalid transfer recovery request.')
  const owned=await readCircleUserWallet(input.userToken,input.chain,input.walletId)
  requireCircleGasStationEvmWallet({...input,wallets:owned?[owned]:[]})
  const {findNativeSendChallenge}=await import('./pocket/native-send-challenge-recovery.js')
  return findNativeSendChallenge({...input,blockchain:EVM_CHAINS[input.chain].blockchain},async path=>{
    try{return await circleJson(path,{method:'GET',userToken:input.userToken,apiKey:circleApiKey({chain:input.chain}),signal:AbortSignal.timeout(10000)})}
    catch(e){if((e as {status?:number}).status===404)return {};throw e}
  })
}

export async function createEarnSolanaSignature(input:{walletId:string;userToken:string;message:string;memo:string}){
 if(!/^0xff0{30}070afbc2[0-9a-f]{816}$/.test(input.message))throw Error('Invalid Gateway message')
 return circleJson<{challengeId:string}>('/v1/w3s/user/sign/message',{
  method:'POST',userToken:input.userToken,apiKey:circleApiKey({chain:'solana'}),
  body:JSON.stringify({walletId:input.walletId,encodedByHex:true,message:input.message,memo:input.memo}),
 })
}
