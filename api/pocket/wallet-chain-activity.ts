import {withProviderFeature} from './provider-usage.js'
import {recoverWalletActivity} from './wallet-activity-recovery.js'
import {createActivityReadPacer} from './activity-read-pacing.js'
import {POCKET_USDT_ASSETS, supportsPocketUsdt} from '../../src/pocket/lib/pocketUsdtAssets.js'
import { createActivityLogReader, createFinalizedActivityReader } from './activity-rpc-budget.js'
import type { ParsedTransactionWithMeta } from '@solana/web3.js'
import { persistObservedWalletActivity } from './activity-feed.js'
import { readLegacyPaymentWallets } from './wallet-migration-history.js'
import { Connection, PublicKey } from '@solana/web3.js'
import { readEvmRpc } from '../evm-read.js'
import { solanaReadFetch } from '../solana-read.js'
import { createWalletActivityReader } from './wallet-activity-cache.js'
import { getAssociatedTokenAddress } from '../solana-token.js'
import { circleLinkKey, readCircleLink } from '../privy-circle-link.js'
import type { PocketActivityRow } from '../../src/pocket/lib/pocketSchemas.js'

const readActivityLogs = createActivityLogReader()
const pacePublicArcLogs = createActivityReadPacer()
// Keep only the activity projection for the hour-long finalized cache. Parsed
// instructions, logs and unrelated balances can dwarf the transfer itself.
export function activityTransaction(tx: ParsedTransactionWithMeta) {
  const stablecoin = (row: SolanaTokenBalance) =>
    row.mint === SOLANA_USDC_MINT.toBase58() || row.mint === POCKET_USDT_ASSETS.solana.address
  return {
    blockTime: tx.blockTime,
    transaction: { signatures: [tx.transaction.signatures[0]] },
    meta: tx.meta && {
      err: !!tx.meta.err,
      preTokenBalances: tx.meta.preTokenBalances?.filter(stablecoin),
      postTokenBalances: tx.meta.postTokenBalances?.filter(stablecoin),
    },
  }
}
type ActivityTransaction = ReturnType<typeof activityTransaction>
const readFinalizedTransactions = createFinalizedActivityReader<ActivityTransaction>()

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const SOLANA_USDC_MINT = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const EVM = {
  ethereum: { token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
  polygon: { token: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' },
  base: { token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  arbitrum: { token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' },
  arc: { token: '0xfffffffffffffffffffffffffffffffffffffffe' },
} as const

export type EvmNetwork = keyof typeof EVM
type RpcLog = { address?: string; transactionHash?: string; blockNumber?: string; blockHash?:string; removed?:boolean; logIndex?: string; topics?: string[]; data?: string }
type SolanaTokenBalance = { mint?: string; owner?: string; uiTokenAmount?: { uiAmountString?: string | null } }

function addressTopic(address: string) {
  return `0x${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`
}

function shortAddress(address: string) {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address
}

function positiveInteger(value: unknown, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback
}

export function evmLogBlockRanges(
  latest: bigint,
  requestedLookback: bigint,
  blockRange: bigint,
  maxChunks: number,
) {
  const safeRange = blockRange > 0n ? blockRange : 10n
  const safeChunks = Math.max(1, Math.floor(maxChunks))
  const availableBlocks = latest + 1n
  const requestedBlocks = requestedLookback > 0n ? requestedLookback : safeRange
  const boundedBlocks = requestedBlocks < safeRange * BigInt(safeChunks)
    ? requestedBlocks
    : safeRange * BigInt(safeChunks)
  const scannedBlocks = boundedBlocks < availableBlocks ? boundedBlocks : availableBlocks
  const firstBlock = availableBlocks - scannedBlocks
  const ranges: Array<{ fromBlock: string; toBlock: string }> = []
  for (let from = firstBlock; from <= latest; from += safeRange) {
    const end = from + safeRange - 1n > latest ? latest : from + safeRange - 1n
    ranges.push({
      fromBlock: `0x${from.toString(16)}`,
      toBlock: `0x${end.toString(16)}`,
    })
  }
  return ranges
}

export function evmTransferTouchesTopic(topics: readonly string[] | undefined, walletTopic: string) {
  const normalized = walletTopic.toLowerCase()
  return topics?.[1]?.toLowerCase() === normalized || topics?.[2]?.toLowerCase() === normalized
}

export async function evmActivity(network: EvmNetwork, wallet: string, signal: AbortSignal, read = readEvmRpc, window?:{from:bigint;to:bigint}): Promise<PocketActivityRow[]> {
  if (!/^0x[\da-f]{40}$/i.test(wallet)) throw new Error('Invalid activity wallet.')
  const arcEndpoint = process.env.PRIVATE_RPC_URL_ARC_MAINNET?.trim()
  const publicArc = network === 'arc' && (!arcEndpoint || /^https:\/\/rpc\.mainnet\.arc\.io\/?$/.test(arcEndpoint))
  async function rpc<T>(method: string, params: any[]): Promise<T> {
    signal.throwIfAborted()
    const perform=()=>withProviderFeature('wallet-activity',()=>read(network, method, params, signal))
    const result = await (publicArc&&method==='eth_getLogs'?pacePublicArcLogs(signal,perform):perform())
    signal.throwIfAborted()
    return result as T
  }
  const config = EVM[network]
  const latest = window?.to??BigInt(await rpc<string>('eth_blockNumber', []))
  const lookback = BigInt(Math.min(2048, positiveInteger(process.env.POCKET_ACTIVITY_EVM_LOOKBACK_BLOCKS, 120)))
  // Read the same bounded history in larger ranges when the provider permits.
  // Explicit small-range overrides remain supported. Restricted providers learn
  // a ten-block fallback without changing coverage or the polling cadence.
  const blockRange = BigInt(Math.min(2048, positiveInteger(process.env.POCKET_ACTIVITY_EVM_LOG_BLOCK_RANGE, 120)))
  const maxChunks = Math.min(12, positiveInteger(process.env.POCKET_ACTIVITY_EVM_MAX_LOG_CHUNKS, 12))
  // Preserve the previous maximum coverage even on an explicitly larger lookback.
  const previousRange = BigInt(Math.min(2048, positiveInteger(process.env.POCKET_ACTIVITY_EVM_LOG_BLOCK_RANGE, publicArc ? 120 : 10)))
  const coverage = lookback < previousRange * BigInt(maxChunks) ? lookback : previousRange * BigInt(maxChunks)
  const ranges = window?evmLogBlockRanges(window.to,window.to-window.from+1n,blockRange,12):evmLogBlockRanges(latest, coverage, blockRange, maxChunks)
  if(window&&BigInt(ranges[0].fromBlock)!==window.from)throw Error('Incomplete recovery range.')
  const topic = addressTopic(wallet)
  let logCount=0
  const logs = await readActivityLogs<RpcLog>(network, ranges, async range => {
    const matches = await Promise.all([[TRANSFER_TOPIC, topic], [TRANSFER_TOPIC, null, topic]].map(topics =>
      rpc<RpcLog[]>('eth_getLogs', [{ address: supportsPocketUsdt(network) ? [config.token, POCKET_USDT_ASSETS[network].address] : config.token, ...range, topics }]),
    ))
    logCount+=matches.flat().length
    if(logCount>2_000)throw new Error('Activity result limit reached.')
    return matches.flat()
  })
  const byId = new Map<string, RpcLog>()
  for (const log of logs) {
    if(window&&(!log.transactionHash||!/^0x[0-9a-f]{64}$/i.test(log.transactionHash)||!log.blockHash||!/^0x[0-9a-f]{64}$/i.test(log.blockHash)||!log.blockNumber||!/^0x[0-9a-f]+$/i.test(log.blockNumber)||BigInt(log.blockNumber)<window.from||BigInt(log.blockNumber)>window.to||log.removed||!log.logIndex||!/^0x[0-9a-f]+$/i.test(log.logIndex)||!log.data||!/^0x[0-9a-f]{64}$/i.test(log.data)))throw Error('Invalid recovery log.')
    if (!evmTransferTouchesTopic(log.topics, topic)) continue
    if (log.transactionHash) byId.set(`${log.transactionHash}:${log.logIndex || '0'}`, log)
  }
  const allBlocks = [...new Set([...byId.values()].map(log => log.blockNumber).filter(Boolean) as string[])]
  if(window&&allBlocks.length>30)throw Error('Recovery timestamp budget reached.')
  const blockNumbers = allBlocks.slice(0, 30)
  const timestamps = new Map<string, number>()
  for (let index = 0; index < blockNumbers.length; index += 4) {
    await Promise.all(blockNumbers.slice(index, index + 4).map(async block => {
      const value = await rpc<{ timestamp?: string;hash?:string;number?:string }>('eth_getBlockByNumber', [block, false])
      if(window&&(!value?.timestamp||!value.hash||value.number!==block||[...byId.values()].some(log=>log.blockNumber===block&&log.blockHash?.toLowerCase()!==value.hash?.toLowerCase())))throw Error('Recovery block changed.')
      if (value?.timestamp) {
        const ts=Number(BigInt(value.timestamp))*1000
        if(window&&(!Number.isSafeInteger(ts)||ts<=0||ts>Date.now()+5000))throw Error('Invalid recovery timestamp.')
        timestamps.set(block,ts)
      }
    }))
  }
  return [...byId.entries()].flatMap(([id, log]) => {
    const asset = log.address?.toLowerCase() === config.token.toLowerCase() ? 'USDC' : supportsPocketUsdt(network) && log.address?.toLowerCase() === POCKET_USDT_ASSETS[network].address.toLowerCase() ? 'USDT' : null
    if (!asset) return []
    const topics = log.topics ?? []
    const sender = topics[1] ? `0x${topics[1].slice(-40)}` : ''
    const recipient = topics[2] ? `0x${topics[2].slice(-40)}` : ''
    const outgoingTransfer = sender.toLowerCase() === wallet.toLowerCase()
    const units = log.data ? BigInt(log.data) : 0n
    if (units <= 0n) return []
    return [{
      eventId: `${network}:${id}`,
      txHash: log.transactionHash || id,
      chain: network,
      payer: outgoingTransfer ? wallet : sender,
      assetSymbol: asset,
      memo: outgoingTransfer ? `${asset} sent` : `${asset} deposit`,
      amount: (Number(units) / (network === 'arc' ? 1e18 : 1e6)).toFixed(6).replace(/\.?0+$/, ''),
      ts: timestamps.get(log.blockNumber || '') || Date.now(),
      source: outgoingTransfer ? 'wallet-withdrawal' : 'wallet-deposit',
      contextLabel: outgoingTransfer ? `To ${shortAddress(recipient)}` : `From ${shortAddress(sender)}`,
      settlementType: 'wallet_transfer',
      paycrestStatus: 'confirmed',
      direction: outgoingTransfer ? 'out' : 'in',
      recipient,
      destination: `${network} ${asset} wallet`,
    } satisfies PocketActivityRow]
  })
}

export function solanaUsdcTransferParties(
  owner: string,
  preBalances: readonly SolanaTokenBalance[] | null | undefined,
  postBalances: readonly SolanaTokenBalance[] | null | undefined,
  mint = SOLANA_USDC_MINT.toBase58(),
) {
  const totals = (rows: readonly SolanaTokenBalance[] | null | undefined) => {
    const result = new Map<string, number>()
    for (const row of rows ?? []) {
      if (row.mint !== mint || !row.owner) continue
      result.set(row.owner, (result.get(row.owner) || 0) + Number(row.uiTokenAmount?.uiAmountString || 0))
    }
    return result
  }
  const before = totals(preBalances)
  const after = totals(postBalances)
  const owners = new Set([...before.keys(), ...after.keys()])
  const deltas = [...owners].map(address => ({ address, delta: (after.get(address) || 0) - (before.get(address) || 0) }))
  const ownerDelta = deltas.find(row => row.address === owner)?.delta || 0
  const counterparty = deltas
    .filter(row => row.address !== owner && Math.abs(row.delta) >= 0.000001 && Math.sign(row.delta) === -Math.sign(ownerDelta))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]?.address || ''
  return { ownerDelta, counterparty }
}

export async function findSolanaUsdcTransfer(input: {
  payer: string
  recipient: string
  amount: string
  notBefore: number
  notAfter?: number
  limit?: number
}) {
  const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com'
  const connection = new Connection(rpcUrl, 'confirmed')
  const payer = new PublicKey(input.payer)
  const recipient = new PublicKey(input.recipient).toBase58()
  const payerAta = await getAssociatedTokenAddress(SOLANA_USDC_MINT, payer, true)
  const signatures = await connection.getSignaturesForAddress(payerAta, { limit: Math.max(1, Math.min(input.limit ?? 100, 100)) }, 'confirmed')
  const transactions = await connection.getParsedTransactions(signatures.map(row => row.signature), { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })
  const expected = Number(input.amount)
  const notAfter = input.notAfter ?? Date.now() + 120_000
  for (let index = 0; index < transactions.length; index += 1) {
    const transaction = transactions[index]
    const confirmedAt = Number(transaction?.blockTime ?? signatures[index]?.blockTime ?? 0) * 1_000
    if (!transaction || transaction.meta?.err || !Number.isFinite(confirmedAt) || confirmedAt < input.notBefore || confirmedAt > notAfter) continue
    const transfer = solanaUsdcTransferParties(payer.toBase58(), transaction.meta?.preTokenBalances, transaction.meta?.postTokenBalances)
    if (transfer.counterparty !== recipient || Math.abs(Math.abs(transfer.ownerDelta) - expected) > 0.000001 || transfer.ownerDelta >= 0) continue
    const txHash = signatures[index]?.signature || transaction.transaction.signatures[0]
    if (txHash) return { txHash, confirmedAt }
  }
  return null
}
export async function solanaActivity(wallet: string, signal: AbortSignal, fetcher: typeof fetch = solanaReadFetch): Promise<PocketActivityRow[]> {
  const rpcUrl = process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com'
  const connection = new Connection(rpcUrl, {
    commitment: 'confirmed', disableRetryOnRateLimit: true,
    fetch: async (url, init) => {
      signal.throwIfAborted()
      const response = await withProviderFeature('wallet-activity',()=>fetcher(url, { ...init, signal }))
      if (!response.ok) {
        await response.body?.cancel()
        throw Object.assign(new Error('Activity provider unavailable.'), { code: response.status === 429 || response.status >= 500 ? -32004 : -32003 })
      }
      return response
    },
  })
  const owner = new PublicKey(wallet)
  const signaturesByMint = await Promise.all([SOLANA_USDC_MINT, new PublicKey(POCKET_USDT_ASSETS.solana.address)].map(async mint => {
    const ata = await getAssociatedTokenAddress(mint, owner, true)
    return connection.getSignaturesForAddress(ata, { limit: 20 }, 'confirmed')
  }))
  const signatures = [...new Map(signaturesByMint.flat().map(row => [row.signature, row])).values()].sort((a,b) => (b.blockTime ?? 0) - (a.blockTime ?? 0)).slice(0,20)
  if (!signatures.length) return []
  signal.throwIfAborted()
  const transactions = await readFinalizedTransactions(rpcUrl, signatures, async missing => {
    const parsed = await connection.getParsedTransactions(missing, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' })
    return parsed.map(tx => tx && activityTransaction(tx))
  })
  signal.throwIfAborted()
  return solanaActivityRows(owner,signatures,transactions)
}
export function solanaActivityRows(owner:PublicKey,signatures:Array<{signature:string;blockTime?:number|null}>,transactions:Array<ParsedTransactionWithMeta|ActivityTransaction|null>):PocketActivityRow[]{
  return transactions.flatMap((transaction, index) => {
    if (!transaction || transaction.meta?.err) return []
    return (['USDC','USDT'] as const).flatMap(asset => {
    const ownerText = owner.toBase58()
    const { ownerDelta: delta, counterparty } = solanaUsdcTransferParties(
      ownerText,
      transaction.meta?.preTokenBalances,
      transaction.meta?.postTokenBalances,
      asset === 'USDT' ? POCKET_USDT_ASSETS.solana.address : SOLANA_USDC_MINT.toBase58(),
    )
    if (Math.abs(delta) < 0.000001) return []
    const signature = signatures[index]?.signature || transaction.transaction.signatures[0]
    return [{
      eventId: `solana:${signature}${asset === 'USDT' ? ':USDT' : ''}`,
      txHash: signature,
      chain: 'solana',
      payer: delta > 0 ? counterparty || 'Solana wallet' : ownerText,
      assetSymbol: asset,
      memo: delta > 0 ? `${asset} deposit` : `${asset} sent`,
      amount: Math.abs(delta).toFixed(6).replace(/\.?0+$/, ''),
      ts: (transaction.blockTime || signatures[index]?.blockTime || Math.floor(Date.now() / 1000)) * 1000,
      source: delta > 0 ? 'wallet-deposit' : 'wallet-withdrawal',
      contextLabel: counterparty
        ? `${delta > 0 ? 'From' : 'To'} ${shortAddress(counterparty)}`
        : delta > 0 ? 'Received on Solana' : 'Sent on Solana',
      settlementType: 'wallet_transfer',
      paycrestStatus: 'confirmed',
      direction: delta > 0 ? 'in' : 'out',
      recipient: delta > 0 ? ownerText : counterparty || undefined,
      destination: `Solana ${asset} wallet`,
    } satisfies PocketActivityRow]
    })
  })
}

const readWalletActivity = createWalletActivityReader(async(network, wallet, signal, owner) => {
  let rows:PocketActivityRow[]
  if (network === 'solana') rows=await solanaActivity(wallet, signal)
  else {
  if (!Object.hasOwn(EVM, network)) throw new Error('Unsupported activity network.')
  rows=await evmActivity(network as EvmNetwork, wallet, signal)
  }
  // Save the responsive recent view before bounded historical catch-up starts.
  await persistObservedWalletActivity(owner,rows)
  try{rows.push(...await recoverWalletActivity(owner,network,wallet,signal))}catch{
    console.warn('[pocket-activity] recovery pending',{network})
  }
  return rows
// Recent rows are already durable above, and recovery saves each page before
// advancing its cursor. Re-saving the combined result repeats both mutations.
})

export async function readPocketWalletChainActivity(
  ownerId: string,
  options: { timeoutMs?: number; limit?: number } = {},
) {
  const timeoutMs = Math.max(500, Math.min(Math.trunc(options.timeoutMs ?? 10_000), 10_000))
  const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 100), 100))
  const links = await readPocketLinkedWalletAddresses(ownerId)
  const results = await Promise.all(links.map(({ network, walletAddress }) =>
    readWalletActivity(ownerId, network, walletAddress, timeoutMs),
  ))
  return results.flat().sort((a, b) => b.ts - a.ts).slice(0, limit)
}

async function loadLinkedWalletAddresses(ownerId: string) {
  const links = await Promise.all(['base', 'arbitrum', 'arc', 'solana', 'ethereum', 'polygon'].map(async network => ({
    network,
    link: await readCircleLink(circleLinkKey(ownerId, network, 'payment')),
  })))
  return links.flatMap(({ network, link }) => link ? [{ network, walletAddress: link.circleWalletAddress }] : [])
}

// The push worker reads activity and the owner's own-address set concurrently.
// Share only the outstanding link lookup, never a completed wallet snapshot.
const loadingLinks = new Map<string, ReturnType<typeof loadLinkedWalletAddresses>>()
export async function readPocketLinkedWalletAddresses(ownerId: string) {
  let loading = loadingLinks.get(ownerId)
  if (!loading) {
    loading = loadLinkedWalletAddresses(ownerId).finally(() => loadingLinks.delete(ownerId))
    loadingLinks.set(ownerId, loading)
  }
  return (await loading).map(link => ({ ...link }))
}

// Durable purchase lookup only. Do not add legacy wallets to automatic RPC scans.
export async function readPocketPurchaseWalletAddresses(ownerId: string) {
  const [active, legacy] = await Promise.all([readPocketLinkedWalletAddresses(ownerId), readLegacyPaymentWallets(ownerId)])
  return [...new Set([...active, ...legacy].map(row => row.network === 'solana' ? row.walletAddress : row.walletAddress.toLowerCase()))]
}
