import {readPocketEurcBalances} from './eurc-balances.js'
import {readPocketNativeBalances} from './native-balances.js'
import { supportsPocketUsdt } from '../../src/pocket/lib/pocketUsdtAssets.js'
import { readCircleDisplayBalance } from './circle-display-balances.js'
import { pocketBalanceRevision } from '../../src/pocket/lib/pocketBalanceRevision.js'
import { readDurableJson } from '../render-durable-store.js'
import type { MigrationPlan } from './wallet-migration-plan.js'
import { pocketWalletUpdateNotice, readPocketWalletUpdate, type PocketWalletUpdateRecord } from './wallet-update-state.js'
import type { Request, Response } from 'express'
import {
  createUnifiedBalanceKitContext,
  getBalances,
} from '@circle-fin/unified-balance-kit'
import type {
  GetBalancesResult,
  UnifiedBalanceChainIdentifier,
} from '@circle-fin/unified-balance-kit'
import {
  circleLinkKey,
  readCircleLink,
  verifiedPrivyUser,
  type CircleLinkRecord,
  type VerifiedLinkUser,
} from '../privy-circle-link.js'
import { readEvmUsdcBalance, readFreshEvmUsdcBalance } from '../evm-balance.js'
import { readSolanaUsdcBalance } from '../solana-balance.js'
import {
  POCKET_NETWORKS,
  type PocketBalanceRow,
  type PocketErrorCode,
  type PocketNetwork,
} from '../../src/pocket/lib/pocketSchemas.js'

type PocketBalancesHandlerDependencies = {
  readNativeBalances?: typeof readPocketNativeBalances
  readDisplayBalance?: typeof readCircleDisplayBalance
  readMigrationPlan?(userId:string):Promise<MigrationPlan|undefined>
  readWalletUpdate?(userId: string): Promise<PocketWalletUpdateRecord | undefined>
  verifyUser(req: Request): Promise<VerifiedLinkUser>
  readLink(key: string): Promise<CircleLinkRecord | null>
  readBalance(network: PocketNetwork, address: string, fresh?: boolean): Promise<number>
}

const LABELS: Record<PocketNetwork, string> = {
  base: 'Base',
  arbitrum: 'Arbitrum',
  arc: 'Arc',
  solana: 'Solana',
  ethereum: 'Ethereum',
  polygon: 'Polygon',
}

const CIRCLE_CHAINS: Record<PocketNetwork, UnifiedBalanceChainIdentifier> = {
  base: 'Base',
  arbitrum: 'Arbitrum',
  arc: 'Arc',
  solana: 'Solana',
  ethereum: 'Ethereum',
  polygon: 'Polygon',
}

const DIRECT_BALANCE_TIMEOUT_MS = 2_000
const FALLBACK_BALANCE_TIMEOUT_MS = 1_500
const circleContext = createUnifiedBalanceKitContext()

async function withTimeout<T>(promise: Promise<T>, label: string, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label} balance lookup timed out`)), timeoutMs)
      }),
    ])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

export function circleAmount(result: GetBalancesResult, chain: UnifiedBalanceChainIdentifier) {
  let amount = 0, matched = false
  for (const account of result.breakdown) {
    for (const row of account.breakdown) {
      if (row.chain === chain) {
        if (typeof row.confirmedBalance !== 'string' || !/^\d+(?:\.\d+)?$/.test(row.confirmedBalance)) throw new Error('Invalid Circle balance result.')
        const parsed = Number(row.confirmedBalance)
        if (!Number.isFinite(parsed) || parsed < 0) throw new Error('Invalid Circle balance result.')
        matched = true
        amount += parsed
      }
    }
  }
  if (!matched || !Number.isFinite(amount)) throw new Error('Circle did not return this network balance.')
  return amount
}

async function readCircleFallback(network: PocketNetwork, address: string) {
  const chain = CIRCLE_CHAINS[network]
  const result = await withTimeout(getBalances(circleContext, {
    token: 'USDC',
    sources: { address, chains: chain },
    includePending: false,
  }), `${LABELS[network]} Circle`, FALLBACK_BALANCE_TIMEOUT_MS)
  return circleAmount(result, chain)
}

export async function readPocketNetworkBalance(network: PocketNetwork, address: string, fresh = false) {
  try {
    if (network === 'solana') {
      const result = await withTimeout(readSolanaUsdcBalance(address), LABELS[network], DIRECT_BALANCE_TIMEOUT_MS)
      return Number(result.balance) / 1_000_000
    }
    return await withTimeout((fresh ? readFreshEvmUsdcBalance : readEvmUsdcBalance)(network, address as `0x${string}`), LABELS[network], DIRECT_BALANCE_TIMEOUT_MS)
  } catch (directError) {
    try {
      const fallback = await readCircleFallback(network, address)
      if (Number.isFinite(fallback) && fallback >= 0) return fallback
    } catch {
      // Preserve the direct reader failure just like the existing browser balance boundary.
    }
    throw directError
  }
}

export function createPocketBalancesHandler(dependencies: PocketBalancesHandlerDependencies) {
  return async function pocketBalancesHandler(req: Request, res: Response) {
    res.setHeader?.('Cache-Control', 'private, no-store')
    function fail(status: number, code: PocketErrorCode, message: string, retryable: boolean) {
      return res.status(status).json({ ok: false, error: { code, message, retryable } })
    }

    if (req.method !== 'GET') return fail(405, 'VALIDATION_FAILED', 'Method not allowed.', false)

    try {
      const started=Date.now()
      const identity = await dependencies.verifyUser(req)
      const verified=Date.now()
      if(req.query?.assets === 'eurc') return res.json({ok:true,rows:await readPocketEurcBalances(identity.userId,dependencies.readLink,undefined,undefined,req.query.refresh==='1')})
      if(req.query?.assets === 'native'){
        const rows=await (dependencies.readNativeBalances??readPocketNativeBalances)(identity.userId,dependencies.readLink)
        const elapsed=Date.now()-verified
        const failed=rows.filter(row=>row.status==='error'||row.valueUsd===null).map(row=>row.network)
        if(verified-started>1500||elapsed>2500||failed.length)
          console.warn('[pocket-native-balance]',{authMs:verified-started,readMs:elapsed,failed})
        return res.json({ok:true,rows})
      }
      if (req.query?.routing === 'bank') {
        // Routing-only snapshot: never publish this partial set as a home total.
        const networks: PocketNetwork[] = ['base', 'arbitrum', 'arc', 'solana', 'polygon']
        const rows = await Promise.all(networks.map(async network => {
          try {
            const link = await dependencies.readLink(circleLinkKey(identity.userId, network, 'payment'))
            if (!link) return { network, balance: 0, wallet: null }
            if (link.chain !== network || (link.purpose ?? 'payment') !== 'payment') throw new Error('Wallet network mismatch.')
            const balance = await dependencies.readBalance(network, link.circleWalletAddress, true)
            if (!Number.isFinite(balance) || balance < 0) throw new Error('Balance unavailable.')
            return { network, balance, wallet: { walletId: link.circleWalletId, address: link.circleWalletAddress, blockchain: link.circleBlockchain, updatedAt: link.updatedAt } }
          } catch {
            return { network, balance: null, wallet: null }
          }
        }))
        return res.json({ ok: true, routing: 'bank', rows })
      }
      if (req.query?.network !== undefined) {
        const network = String(req.query.network) as PocketNetwork
        if (!POCKET_NETWORKS.includes(network)) return fail(400, 'VALIDATION_FAILED', 'Choose a supported network.', false)
        const link = await dependencies.readLink(circleLinkKey(identity.userId, network, 'payment'))
        if (!link) return res.json({ok:true,network,balance:0,wallet:null})
        if (link.chain !== network || (link.purpose ?? 'payment') !== 'payment') return fail(503,'PROVIDER_UNAVAILABLE','Wallet network could not be verified.',true)
        const balance = dependencies.readDisplayBalance
          ? (await dependencies.readDisplayBalance(link,()=>dependencies.readBalance(network,link.circleWalletAddress,true),req.query?.refresh==='1')).balance
          : await dependencies.readBalance(network,link.circleWalletAddress,true)
        if (!Number.isFinite(balance) || balance < 0) return fail(503,'PROVIDER_UNAVAILABLE','Balance unavailable.',true)
        return res.json({ok:true,network,balance,wallet:{walletId:link.circleWalletId,address:link.circleWalletAddress,blockchain:link.circleBlockchain,updatedAt:link.updatedAt}})
      }
      const updatePromise = dependencies.readWalletUpdate
        ? withTimeout(Promise.resolve().then(() => dependencies.readWalletUpdate!(identity.userId)), 'Wallet update', 500).catch(() => undefined)
        : Promise.resolve(undefined)
      const planPromise=dependencies.readMigrationPlan ? withTimeout(Promise.resolve().then(()=>dependencies.readMigrationPlan!(identity.userId)), 'Migration status', 1500).catch(()=>undefined) : Promise.resolve(undefined)
      const links: Partial<Record<'base' | 'arbitrum' | 'arc', CircleLinkRecord>> = {}
      const rows = await Promise.all(POCKET_NETWORKS.map(async (network): Promise<PocketBalanceRow> => {
        const link = await dependencies.readLink(circleLinkKey(identity.userId, network, 'payment'))
        const walletRevision = await pocketBalanceRevision(network, link ? { address: link.circleWalletAddress, walletId: link.circleWalletId, updatedAt: link.updatedAt } : undefined)
        if (!link) {
          return { key: network, label: LABELS[network], balance: 0, status: 'ok', walletRevision, observedAt: Date.now(), ...(supportsPocketUsdt(network)?{usdt:0}:{}) }
        }
        if (link.chain !== network || (link.purpose ?? 'payment') !== 'payment') {
          throw Object.assign(new Error('Stored Circle wallet link did not match its payment network.'), { status: 500 })
        }
        try {
          if (network !== 'solana') links[network] = link
          // Return completed networks before the mobile snapshot deadline. A late
          // provider read still fills the shared provider cache for the next refresh.
          const fresh = req.query?.refresh === '1'
          const read = dependencies.readDisplayBalance
            ? dependencies.readDisplayBalance(link, () => dependencies.readBalance(network, link.circleWalletAddress, true), fresh)
            : dependencies.readBalance(network, link.circleWalletAddress, fresh).then(balance => ({ balance, observedAt: Date.now() }))
          const display = await withTimeout(read, LABELS[network], 4_500)
          const balance = display.balance
          if (!Number.isFinite(balance) || balance < 0) throw new Error('Balance reader returned an invalid amount.')
          return { key: network, label: LABELS[network], balance, status: 'ok', walletRevision, observedAt: display.observedAt, ...('usdt' in display && typeof display.usdt === 'number' && Number.isFinite(display.usdt) && display.usdt >= 0 ? {usdt:display.usdt} : {}) }
        } catch {
          return {
            key: network,
            label: LABELS[network],
            balance: 0,
            walletRevision,
            status: 'error',
            error: `${LABELS[network]} balance is temporarily unavailable.`,
          }
        }
      }))
      const mainnetTotal = rows.reduce((sum, row) => sum + row.balance, 0)
      const unavailableNetworks = rows.filter(row => row.status === 'error').map(row => row.key)
      let walletUpdate: 'hidden' | 'available' | 'resume' = 'hidden'
      try { walletUpdate = pocketWalletUpdateNotice({ userId: identity.userId, record: await updatePromise, migrationPlan: await planPromise, links, rows }) } catch { /* Optional notice must not interrupt balances. */ }
      return res.json({ ok: true, total: mainnetTotal, totalComplete: unavailableNetworks.length === 0, unavailableNetworks, rows, walletUpdate })
    } catch (error) {
      const normalized = error as Error & { status?: number }
      if (normalized.status === 401) return fail(401, 'AUTH_REQUIRED', normalized.message, false)
      if (normalized.status === 403) return fail(403, 'FORBIDDEN', normalized.message, false)
      if (normalized.status === 429) return fail(429, 'RATE_LIMITED', normalized.message, true)
      if ((normalized.status ?? 0) >= 500) return fail(503, 'PROVIDER_UNAVAILABLE', normalized.message, true)
      return fail(500, 'INTERNAL_ERROR', normalized.message || 'Circle Pocket balance read failed.', true)
    }
  }
}

export default createPocketBalancesHandler({
  verifyUser: verifiedPrivyUser,
  readLink: readCircleLink,
  readBalance: readPocketNetworkBalance,
  readDisplayBalance: readCircleDisplayBalance,
  readWalletUpdate: readPocketWalletUpdate,
  readMigrationPlan:userId=>readDurableJson<MigrationPlan>('pocket:wallet-migration-plan:v1:'+userId),
})
