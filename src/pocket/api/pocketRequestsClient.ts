import type {RequestAsset,RequestNetwork} from '../lib/pocketRequestAssets'
import type { PocketPaymentLiquidityCheckpoint } from '../controllers/usePocketPaymentLiquidityController'
import { POCKET_API } from '../lib/pocketSchemas'

export type PocketRequestItem = { submittedHash?:string;asset?:RequestAsset; linkUrl?:string; id: string; eventId: string; direction: 'incoming' | 'outgoing'; senderPocketId: string; senderName: string; recipientPocketId: string; recipientName: string; title: string; amount: string; flexibleAmount: boolean; network: RequestNetwork | 'multi'; paymentPath: string; recipientAddress?: string; status: 'pending' | 'accepted' | 'declined' | 'paid' | 'cancelled'; transactionHash: string; createdAt: number; updatedAt: number }
export const POCKET_REQUESTS_UPDATED_EVENT = 'pocket:requests-updated'
function announcePocketRequestsUpdated() { window.dispatchEvent(new Event(POCKET_REQUESTS_UPDATED_EVENT)) }
const message = (data: unknown, fallback: string) => {
  if (!data || typeof data !== 'object') return fallback
  const error = (data as { error?: unknown }).error
  if (typeof error === 'string') return error
  return error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
    ? (error as { message: string }).message
    : fallback
}
type RequestData = { ok?: boolean; request?: PocketRequestItem; requests?: PocketRequestItem[]; unreadCount?: number; route?: PocketPaymentLiquidityCheckpoint }
// Memory only, bounded and token-scoped. Never share one account's inbox with another.
const inboxReads = new Map<string, { pending?: Promise<RequestData>; data?: RequestData; readAt: number; retryAt: number; error?: Error }>()
function inboxState(token: string) {
  let state = inboxReads.get(token)
  if (!state) {
    if (inboxReads.size >= 4) inboxReads.delete(inboxReads.keys().next().value!)
    state = { readAt: 0, retryAt: 0 }; inboxReads.set(token, state)
  }
  return state
}
async function call(accessToken: string, body?: Record<string, unknown>) {
  const response = await fetch(POCKET_API.requests, { signal: AbortSignal.timeout(12_000), cache: 'no-store', method: body ? 'POST' : 'GET', headers: { 'x-pocket-request-assets':'1', authorization: 'Bearer ' + accessToken, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const data = await response.json().catch(() => undefined) as { ok?: boolean; request?: PocketRequestItem; requests?: PocketRequestItem[]; unreadCount?: number; route?: PocketPaymentLiquidityCheckpoint } | undefined
  if (!response.ok || !data?.ok) {
    const error = new Error(message(data, 'Requests are temporarily unavailable. Try again shortly.'))
    if (response.status === 429 && !body) {
      const value = response.headers.get('Retry-After') || '60'
      const seconds = Number(value)
      const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now()
      const state = inboxState(accessToken)
      state.retryAt = Date.now() + Math.max(1000, Number.isFinite(delay) ? delay : 60_000)
      state.error = error
    }
    throw error
  }
  if (body) inboxState(accessToken).readAt = 0
  return data
}
export async function createPocketUserRequest(input: { asset?:RequestAsset; accessToken: string; recipientPocketId: string; eventId: string; title: string; amount: string; network: Exclude<PocketRequestItem['network'], 'multi'> }) { const data = await call(input.accessToken, { action: 'create', asset:input.asset, recipientPocketId: input.recipientPocketId, eventId: input.eventId, title: input.title, amount: input.amount, network: input.network }); if (!data.request) throw new Error('Pocket request response was invalid.'); announcePocketRequestsUpdated(); return data.request }
async function readInbox(accessToken: string) {
  const state = inboxState(accessToken)
  if (state.pending) return state.pending
  if (Date.now() < state.retryAt) throw state.error
  if (state.data && Date.now() - state.readAt < 3000) return state.data
  state.pending = call(accessToken).then(data => {
    state.data = data; state.readAt = Date.now(); state.retryAt = 0; state.error = undefined
    return data
  }).finally(() => { state.pending = undefined })
  return state.pending
}
export function cachedPocketRequestInbox(accessToken: string) { const data=inboxReads.get(accessToken)?.data; return data ? {requests:data.requests ?? [],unreadCount:data.unreadCount ?? 0} : undefined }
export async function readPocketRequests(accessToken: string) { return (await readPocketRequestInbox(accessToken)).requests }
export async function readPocketRequestInbox(accessToken: string) { const data = await readInbox(accessToken); return { requests: data.requests ?? [], unreadCount: Number.isSafeInteger(data.unreadCount) ? data.unreadCount! : 0 } }
export async function markPocketRequestsRead(accessToken: string) { await call(accessToken, { action: 'mark-read' }); announcePocketRequestsUpdated() }
export async function decidePocketRequest(accessToken: string, id: string, decision: 'accept' | 'decline') { const data = await call(accessToken, { action: decision, id }); if (!data.request) throw new Error('Pocket request response was invalid.'); announcePocketRequestsUpdated(); return data.request }
export async function reconcilePocketRequest(accessToken: string, id: string) { const data = await call(accessToken, { action: 'reconcile', id }); if (!data.request) throw new Error('Pocket payment reconciliation was invalid.'); if (data.request.status === 'paid') announcePocketRequestsUpdated(); return data.request }
export async function completePocketRequest(accessToken: string, id: string, transactionHash: string) { const data = await call(accessToken, { action: 'complete', id, transactionHash }); if (!data.request) throw new Error('Pocket payment confirmation was invalid.'); announcePocketRequestsUpdated(); return data.request }
export async function readPocketRequestRoute(accessToken: string, id: string) { const data = await call(accessToken, { action: 'route-status', id }); return data.route ?? null }
export async function startPocketRequestRoute(accessToken: string, id: string, route: { source: PocketPaymentLiquidityCheckpoint['source']; destination: PocketPaymentLiquidityCheckpoint['destination']; amount: string }) { const data = await call(accessToken, { action: 'route-start', id, ...route }); if (!data.route) throw new Error('Pocket payment route response was invalid.'); return data.route }
export async function updatePocketRequestRoute(accessToken: string, id: string, route: { phase: 'submitted' | 'completed' | 'failed'; txHash?: string }) { const data = await call(accessToken, { action: 'route-update', id, phase: route.phase, transactionHash: route.txHash ?? '' }); return data.route ?? null }

export type PocketRequestUser = { pocketId: string; displayName: string; verified: boolean }
export async function resolvePocketRequestUser(accessToken: string, pocketId: string) {
  const response = await fetch(POCKET_API.requests, { signal: AbortSignal.timeout(12_000), method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'resolve-request-user', pocketId }) })
  const data = await response.json().catch(() => undefined) as { ok?: boolean; user?: PocketRequestUser } | undefined
  if (!response.ok || !data?.ok || !data.user) throw new Error(message(data, 'Pocket user could not be resolved.'))
  return data.user
}

export type PocketResolvedRecipient = { pocketId: string; name: string; network: 'base' | 'arbitrum' | 'arc' | 'solana' | 'ethereum' | 'polygon'; address: string }
export async function resolvePocketRecipient(accessToken: string, pocketId: string, network: PocketResolvedRecipient['network']) {
  const response = await fetch(POCKET_API.requests, { signal: AbortSignal.timeout(12_000), method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'resolve-recipient', pocketId, network }) })
  const data = await response.json().catch(() => undefined) as { ok?: boolean; recipient?: PocketResolvedRecipient } | undefined
  if (!response.ok || !data?.ok || !data.recipient) throw new Error(message(data, 'Pocket user could not be resolved.'))
  return data.recipient
}

export async function cancelPocketRequest(accessToken: string, id: string) { const data = await call(accessToken, { action: "cancel", id }); if (!data.request) throw new Error("Request could not be cancelled."); announcePocketRequestsUpdated(); return data.request }

export async function preparePocketRequestPayment(accessToken:string,id:string){const data=await call(accessToken,{action:'prepare-payment',id});if(!data.request?.recipientAddress)throw Error('The requested wallet is unavailable.');return data.request}

export async function createPocketLinkRequest(input:{asset?:RequestAsset;accessToken:string;eventId:string;title:string;amount:string;network:Exclude<PocketRequestItem['network'],'multi'>}){const {accessToken,...body}=input;const data=await call(accessToken,{action:'create-link',...body});if(!data.request?.linkUrl||!/^https:\/\/pocket\.hashpaylink\.com\/request\/[A-Za-z0-9_-]{32}$/.test(data.request.linkUrl))throw Error('Request link is unavailable.');announcePocketRequestsUpdated();return data.request}
export async function claimPocketLinkRequest(accessToken:string,code:string){const data=await call(accessToken,{action:'claim-link',code});if(!data.request)throw Error('Request is unavailable.');announcePocketRequestsUpdated();return data.request}

export async function readPocketRequestAssets(){const response=await fetch(POCKET_API.requests+'?capabilities=1',{cache:'no-store',signal:AbortSignal.timeout(12000)});const data=await response.json();if(!response.ok||!data.ok||!Array.isArray(data.assets))throw Error('Could not update available assets.');return data.assets as {asset:RequestAsset;networks:RequestNetwork[]}[]}
