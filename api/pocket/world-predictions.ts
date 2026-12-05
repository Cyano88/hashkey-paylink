import {inspectWorldSigningEnvelope} from './world-prediction-signature.js'
import {PublicKey} from '@solana/web3.js'

const metadataApi = 'https://api.world.xyz'
const orderApi = 'https://quote-api.world.xyz'
const settlementMint = 'CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH'
const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const series = 'WXBTC60M'

async function readWorld(url: URL) {
  const key = process.env.WORLD_API_KEY
  if (!key) throw Error('World API access is not configured.')
  const response = await fetch(url, {
    headers: {'x-api-key': key, 'user-agent': 'HashPayLink/1.0', accept: 'application/json'},
    redirect: 'error', signal: AbortSignal.timeout(12000), cache: 'no-store',
  })
  if (!response.ok) throw Error('World '+url.pathname+' returned HTTP '+response.status+'.')
  return response.json()
}

type WorldMarket = {
  ticker: string; eventTicker: string; title: string; status: string; openTime: number; closeTime: number
  yesSubTitle: string; rulesPrimary: string
  accounts: Record<string, {yesMint: string; noMint: string}>
}

export async function currentBitcoinMarket() {
  const url = new URL('/api/v1/events', metadataApi)
  url.search = new URLSearchParams({seriesTicker: series, status: 'active', withNestedMarkets: 'true'}).toString()
  const {events} = await readWorld(url)
  const now = Date.now()/1000
  for (const event of events ?? []) {
    for (const market of (event.markets ?? []) as WorldMarket[]) {
      if (!market.ticker?.startsWith(series+'-') || market.status !== 'active' ||
          !(market.openTime <= now && now < market.closeTime)) continue
      const account = market.accounts?.[settlementMint]
      if (!account || account.yesMint === account.noMint) continue
      return {ticker: market.ticker, title: market.title, closesAt: market.closeTime,
        target: market.yesSubTitle, rules: market.rulesPrimary,
        up: new PublicKey(account.yesMint).toBase58(), down: new PublicKey(account.noMint).toBase58()}
    }
  }
  throw Error('There is no open hourly Bitcoin market.')
}

// Inspection only. Transaction bytes are never returned to the caller or submitted.
export async function inspectBitcoinOrder(market: Awaited<ReturnType<typeof currentBitcoinMarket>>,
  side: 'up'|'down', usdcUnits: string, wallet?: PublicKey) {
  if (!/^[1-9][0-9]{0,18}$/.test(usdcUnits)) throw Error('Invalid USDC amount.')
  const url = new URL('/order', orderApi)
  url.search = new URLSearchParams({inputMint: usdcMint, outputMint: market[side], amount: usdcUnits,
    transactionVersion: 'v0', ...(wallet ? {userPublicKey: wallet.toBase58()} : {})}).toString()
  const q = await readWorld(url)
  if (Date.now() >= market.closesAt*1000 || q.inputMint !== usdcMint || q.outputMint !== market[side] ||
      String(q.inAmount) !== usdcUnits || !/^[1-9][0-9]*$/.test(String(q.minOutAmount)) ||
      !/^[1-9][0-9]*$/.test(String(q.outAmount)) || BigInt(q.minOutAmount)>BigInt(q.outAmount)) {
    throw Error('World quote no longer matches this selection.')
  }
  const quote = {side, inputUnits: usdcUnits, outcomeUnits: String(q.outAmount), minimumOutcomeUnits: String(q.minOutAmount)}
  if (!wallet) return quote
  if (typeof q.transaction !== 'string' || q.transaction.length>1644) throw Error('No compatible Pocket transaction returned.')
  const tx = inspectWorldSigningEnvelope(q.transaction, wallet)
  return {...quote, wireVersion: tx.message.version, bytes: tx.serialize().length,
    signerCount: tx.signatures.length, walletSignerIndex: 0}

}
