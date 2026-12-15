import type { PocketFundingReference } from '../lib/pocketPaymentFunding'
import { POCKET_API } from '../lib/pocketSchemas'

export type PocketBridgeNetwork = 'base' | 'arbitrum' | 'arc' | 'solana' | 'ethereum' | 'polygon'
export type PocketBridgeQuote = {
  quoteToken?: string
  source: PocketBridgeNetwork
  destination: PocketBridgeNetwork
  amount: string
  fee: string
  total: string
  receive: string
  destinationAddress: string
  expiresAt: number
}

function message(data: any) {
  return data?.error?.message || data?.error || 'Bridge request failed.'
}

export async function readPocketBridgeQuote(input: { purpose?: 'cash'; circleUserToken?: string; accessToken: string; source: PocketBridgeNetwork; destination: PocketBridgeNetwork; amount: string; fetcher?: typeof fetch }) {
  const response = await (input.fetcher ?? fetch)(POCKET_API.bridge, {
    signal: AbortSignal.timeout(20_000),
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${input.accessToken}` },
    body: JSON.stringify({ action: 'quote', purpose:input.purpose, circleUserToken: input.circleUserToken, source: input.source, destination: input.destination, amount: input.amount }),
  })
  const data = await response.json().catch(() => ({})) as { ok?: boolean; quote?: PocketBridgeQuote; error?: any;code?:string;maximumAmountUnits?:string }
  if (!response.ok || data.ok !== true || !data.quote) throw Object.assign(new Error(message(data)),{status:response.status,code:data.code||data.error?.code,maximumAmountUnits:data.maximumAmountUnits})
  return data.quote
}

export async function readPocketBridgeStatus(input: { accessToken: string; source: PocketBridgeNetwork; txHash: string; fetcher?: typeof fetch }) {
  const query = new URLSearchParams({ action: 'status', source: input.source, txHash: input.txHash })
  const response = await (input.fetcher ?? fetch)(`${POCKET_API.bridge}?${query}`, { signal:AbortSignal.timeout(12_000), headers: { authorization: `Bearer ${input.accessToken}` } })
  const data = await response.json().catch(() => ({})) as { ok?: boolean; status?: string; sourceConfirmed?: boolean; destinationTxHash?: string; error?: unknown }
  if (!response.ok || data.ok !== true) throw new Error(message(data))
  return data
}

export async function recordPocketBridge(input: { purpose?:'cash'; funding?: PocketFundingReference; accessToken: string; source: PocketBridgeNetwork; destination: PocketBridgeNetwork; amount: string; txHash: string; status: 'submitted' | 'completed'; fetcher?: typeof fetch }) {
  const response = await (input.fetcher ?? fetch)(POCKET_API.bridge, {
    signal: AbortSignal.timeout(12_000),
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${input.accessToken}` },
    body: JSON.stringify({ action: 'record', purpose: input.purpose, funding: input.funding, source: input.source, destination: input.destination, amount: input.amount, txHash: input.txHash, status: input.status }),
  })
  const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: unknown }
  if (!response.ok || data.ok !== true) throw new Error(message(data))
}

export async function readPendingPocketBridges(input: { accessToken: string; fetcher?: typeof fetch }) {
  const response = await (input.fetcher ?? fetch)(`${POCKET_API.bridge}?action=pending`, { signal:AbortSignal.timeout(12_000), headers: { authorization: `Bearer ${input.accessToken}` } })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || data.ok !== true || !Array.isArray(data.pending)) throw new Error(message(data))
  return data.pending as unknown[]
}
