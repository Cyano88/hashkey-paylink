import {createHmac} from 'node:crypto'

export type WorldOrderQuote = {
  id: string
  ownerId: string
  walletId: string
  walletAddress: string
  ticker: string
  series?: string
  side: 'up'|'down'
  direction?: 'buy'|'sell'
  inputUnits: string
  outcomeUnits: string
  minimumOutcomeUnits: string
  inputMint?: string
  outputMint?: string
  outputUnits?: string
  minimumOutputUnits?: string
  executionMode?: 'sync'|'async'
  reviewedTransaction: string
  blockhash: string
  feeLamports: number
  fundingLamports: number
  issuedAt: number
  expiresAt: number
}

export const WORLD_QUOTE_TTL_MS = 25_000

function mac(payload: string) {
  const secret = process.env.POCKET_WORLD_QUOTE_SECRET || ''
  if (secret.length < 32) throw Error('World order signing unavailable.')
  return createHmac('sha256', secret).update('pocket:world-order:v1:' + payload).digest()
}

export function sealWorldOrder(q: WorldOrderQuote) {
  const payload = Buffer.from(JSON.stringify(q)).toString('base64url')
  return payload + '.' + mac(payload).toString('base64url')
}

export function openWorldOrder(token: string, ownerId: string, now = Date.now(), recovery = false): WorldOrderQuote {
  const [payload, signature] = String(token || '').split('.')
  if (!payload || !signature) throw Object.assign(Error('Invalid order quote.'), {status:400})
  const expected = mac(payload)
  let received: Buffer
  try { received = Buffer.from(signature, 'base64url') } catch { throw Object.assign(Error('Invalid order quote.'), {status:400}) }
  if (received.length !== expected.length) throw Object.assign(Error('Invalid order quote.'), {status:400})
  let equal = 0
  for (let i = 0; i < expected.length; i++) equal |= expected[i] ^ received[i]
  if (equal !== 0) throw Object.assign(Error('Invalid order quote.'), {status:400})
  let q: WorldOrderQuote
  try { q = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { throw Object.assign(Error('Invalid order quote.'), {status:400}) }
  if (q.ownerId !== ownerId) throw Object.assign(Error('Quote owner mismatch.'), {status:403})
  if (!recovery && now >= q.expiresAt) throw Object.assign(Error('This review expired. Preview a fresh price.'), {status:409})
  return q
}

export function worldOrderReview(q: WorldOrderQuote) {
  return {
    ticker: q.ticker,
    side: q.side,
    direction: q.direction || 'buy',
    inputUnits: q.inputUnits,
    outputUnits: q.outputUnits || q.outcomeUnits,
    minimumOutputUnits: q.minimumOutputUnits || q.minimumOutcomeUnits,
    outcomeUnits: q.outcomeUnits,
    minimumOutcomeUnits: q.minimumOutcomeUnits,
    inputMint: q.inputMint,
    outputMint: q.outputMint,
    executionMode: q.executionMode || 'sync',
    feeLamports: q.feeLamports,
    fundingLamports: q.fundingLamports,
    expiresAt: q.expiresAt,
  }
}
