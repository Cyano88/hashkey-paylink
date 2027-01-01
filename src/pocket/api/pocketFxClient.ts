import { POCKET_API } from '../lib/pocketSchemas'

export type PocketFxQuote = {
  asset?: 'USDC' | 'USDT'
  currency: 'NGN' | 'UGX'
  symbol: '₦' | 'UGX'
  amount: string
  rate: number
  source: 'paycrest'
  side: 'sell'
  quotedAt: number
  expiresAt: number
  stale?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parsePocketFxQuote(value: unknown): PocketFxQuote {
  if (!isRecord(value) || value.ok !== true || !isRecord(value.quote)) {
    const message = isRecord(value) && typeof value.error === 'string' ? value.error : 'Live FX rate is unavailable.'
    throw new Error(message)
  }
  // Older bank APIs emitted a double-encoded naira sign. Keep currency validation strict.
  let quote = value.quote
  if (quote.currency === 'NGN' && quote.symbol === 'Ã¢â€šÂ¦') {
    quote = { ...quote, symbol: '\u20a6' }
  }
  if (
    (quote.asset !== undefined && quote.asset !== 'USDC' && quote.asset !== 'USDT')
    || (quote.currency !== 'NGN' && quote.currency !== 'UGX')
    || quote.symbol !== (quote.currency === 'NGN' ? '₦' : 'UGX')
    || typeof quote.amount !== 'string'
    || !/^\d+(?:\.\d{1,6})?$/.test(quote.amount)
    || Number(quote.amount) <= 0
    || quote.source !== 'paycrest'
    || quote.side !== 'sell'
    || typeof quote.rate !== 'number'
    || !Number.isFinite(quote.rate)
    || quote.rate <= 0
    || typeof quote.quotedAt !== 'number'
    || typeof quote.expiresAt !== 'number'
    || quote.expiresAt <= quote.quotedAt
    || (quote.stale !== undefined && typeof quote.stale !== 'boolean')
  ) {
    throw new Error('Live FX rate response was invalid.')
  }
  return quote as PocketFxQuote
}

export async function readPocketFxQuote(amount = '1', fetcher: typeof fetch = fetch, currency: 'NGN' | 'UGX' = 'NGN', asset:'USDC'|'USDT'='USDC'): Promise<PocketFxQuote> {
  const params = new URLSearchParams({ currency, amount, ...(asset==='USDT'?{asset}:{}) })
  const response = await fetcher(`${POCKET_API.fxQuote}?${params.toString()}`, { method: 'GET', signal: AbortSignal.timeout(15_000) })
  const data = await response.json().catch(() => undefined)
  if (!response.ok) {
    const message = isRecord(data) && typeof data.error === 'string' ? data.error : 'Live FX rate is unavailable.'
    throw new Error(message)
  }
  const quote = parsePocketFxQuote(data)
  if (quote.currency !== currency || quote.amount !== amount || (quote.asset ?? 'USDC') !== asset) throw new Error('Live FX quote did not match the request.')
  return quote
}
