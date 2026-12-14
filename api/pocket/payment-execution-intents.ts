import type {CheckoutRecord} from '../hosted-checkouts.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { hasRenderDurableStore, mutateDurableJson, readDurableJson, queryDurablePostgres } from '../render-durable-store.js'
import { appendPocketMoneyLedgerEvent, type PocketMoneyLedgerInput } from './money-ledger.js'
import { paymentAssetAmount, paymentToken, type PaymentToken } from './payment-asset.js'

export type PaymentExecutionKind = 'bank_payout' | 'bill_payment' | 'pos_settlement' | 'hosted_checkout' | 'wallet_transfer' | 'service_funding'
export type PaymentExecutionState = 'prepared' | 'authorized' | 'submitted' | 'processing' | 'completed' | 'failed' | 'expired' | 'needs_review'
export type PaymentExecutionIntent = {
  id: string; ownerId: string; idempotencyKey: string; requestHash: string
  kind: PaymentExecutionKind; state: PaymentExecutionState; asset: string; amount: string; token?: PaymentToken
  sourceNetwork: string; settlementNetwork: string; destinationType: string
  resourceId?: string; providerReference?: string; transactionHash?: string; failureCode?: string
  metadata: Record<string, string>; createdAt: number; updatedAt: number
}
type Store = { intents: Record<string, PaymentExecutionIntent>; idempotency: Record<string, string>; ledgerOutbox: Record<string, PocketMoneyLedgerInput> }
type CreateInput = Pick<PaymentExecutionIntent, 'ownerId' | 'idempotencyKey' | 'kind' | 'amount' | 'sourceNetwork' | 'settlementNetwork' | 'destinationType'> & { token?: PaymentToken; metadata?: Record<string, string> }
type UpdateInput = { reconcileExpiredCheckout?: boolean; ownerId: string; intentId: string; state?: PaymentExecutionState; expectedState?: PaymentExecutionState; resourceId?: string; providerReference?: string; transactionHash?: string; failureCode?: string; metadata?: Record<string, string> }
type Options = { readVerifiedCheckout?: (id:string)=>Promise<CheckoutRecord|null>; storePath?: string; storeKey?: string; durable?: boolean; isRender?: boolean; now?: () => number; createId?: () => string; mutateDurable?: typeof mutateDurableJson; readDurable?: typeof readDurableJson; appendLedger?: typeof appendPocketMoneyLedgerEvent }

const STORE_PATH = process.env.POCKET_PAYMENT_EXECUTION_STORE ?? './data/pocket-payment-executions.json'
const STORE_KEY = (process.env.POCKET_PAYMENT_EXECUTION_STORE_KEY ?? 'hashpaylink:pocket-payment-executions').trim()
const IS_RENDER = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL)
export class PaymentExecutionConflictError extends Error { status = 409 }
export class PaymentExecutionNotFoundError extends Error { status = 404 }

function clean(value: unknown, max: number) { return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max) }
const amount = paymentAssetAmount
function safeMetadata(value?: Record<string, string>) {
  return Object.fromEntries(Object.entries(value ?? {}).map(([key, item]) => [clean(key, 60), clean(item, 240)]).filter(([key]) => key))
}
function tokenMetadata(token?: PaymentToken): Record<string, string> {
  return token ? { tokenAddress: token.address, tokenDecimals: String(token.decimals), tokenChainId: String(token.chainId), tokenSymbol: token.symbol } : {}
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}
function scope(ownerId: string, kind: string, idempotencyKey: string) { return createHash('sha256').update(`${ownerId}\0${kind}\0${idempotencyKey}`).digest('hex') }
function requestHash(input: CreateInput) {
  const token = paymentToken(input.token, input.sourceNetwork, input.settlementNetwork)
  return createHash('sha256').update(canonical({ amount: amount(input.amount, token), ...(token ? { token } : {}), destinationType: clean(input.destinationType, 60), kind: input.kind, metadata: safeMetadata(input.metadata), settlementNetwork: clean(input.settlementNetwork, 30).toLowerCase(), sourceNetwork: clean(input.sourceNetwork, 30).toLowerCase() })).digest('hex')
}
const transitions: Record<PaymentExecutionState, PaymentExecutionState[]> = {
  prepared: ['authorized', 'failed', 'expired', 'needs_review'], authorized: ['submitted', 'failed', 'expired', 'needs_review'],
  submitted: ['processing', 'completed', 'failed', 'needs_review'], processing: ['completed', 'failed', 'needs_review'],
  completed: [], failed: [], expired: [], needs_review: ['submitted', 'processing', 'completed', 'failed'],
}
function normalizedStore(value?: Partial<Store>): Store { return { intents: value?.intents ?? {}, idempotency: value?.idempotency ?? {}, ledgerOutbox: value?.ledgerOutbox ?? {} } }

export function createPaymentExecutionRepository(options: Options = {}) {
  const storePath = resolve(options.storePath ?? STORE_PATH), storeKey = options.storeKey ?? STORE_KEY
  const durable = options.durable ?? hasRenderDurableStore(), isRender = options.isRender ?? IS_RENDER
  const now = options.now ?? Date.now, createId = options.createId ?? (() => `pex_${randomUUID()}`)
  const mutateRemote = options.mutateDurable ?? mutateDurableJson, readRemote = options.readDurable ?? readDurableJson
  const appendLedger = options.appendLedger ?? (options.durable === undefined && options.storePath === undefined && options.mutateDurable === undefined ? appendPocketMoneyLedgerEvent : undefined)
  let queue = Promise.resolve()
  async function readLocal() { try { return normalizedStore(JSON.parse(await readFile(storePath, 'utf8')) as Store) } catch { return normalizedStore() } }
  async function writeLocal(store: Store) { await mkdir(dirname(storePath), { recursive: true }); await writeFile(storePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8') }
  async function readStore() { if (durable) return normalizedStore(await readRemote<Store>(storeKey)); if (isRender) throw new Error('Durable payment execution storage is not configured.'); return readLocal() }
  async function mutate<T>(fn: (store: Store) => T) {
    if (durable) {
      let result: T | undefined
      try { await mutateRemote<Store>(storeKey, current => { const store = normalizedStore(current); result = fn(store); return store }) }
      catch (error) { if (error instanceof PaymentExecutionConflictError || error instanceof PaymentExecutionNotFoundError) throw error; throw new Error('Durable payment execution storage failed.') }
      if (result === undefined) throw new Error('Payment execution mutation returned no result.')
      return result
    }
    if (isRender) throw new Error('Durable payment execution storage is not configured.')
    let result: T | undefined
    const run = queue.then(async () => { const store = await readLocal(); result = fn(store); await writeLocal(store) })
    queue = run.catch(() => undefined); await run; return result as T
  }
  async function flushLedgerOutbox() {
    if (!appendLedger) return
    const pending = Object.entries((await readStore()).ledgerOutbox)
    for (const [eventKey, event] of pending) {
      await appendLedger(event)
      await mutate(store => { delete store.ledgerOutbox[eventKey]; return true })
    }
  }
  return {
    async create(input: CreateInput, bankOrder?: { resourceId: string; providerReference: string }) {
      const ownerId = clean(input.ownerId, 180), idempotencyKey = clean(input.idempotencyKey, 160)
      if (!ownerId || !idempotencyKey) throw Object.assign(new Error('Payment execution identity and idempotency key are required.'), { status: 400 })
      const hash = requestHash(input)
      const token = paymentToken(input.token, input.sourceNetwork, input.settlementNetwork)
      if (token && !(token.chainId === 8453 ? input.kind === 'bill_payment' : ['hosted_checkout', 'wallet_transfer'].includes(input.kind))) throw Object.assign(new Error('This payment rail does not support token amounts.'), { status: 400 })
      const prepare = (store: Store) => {
        const key = scope(ownerId, input.kind, idempotencyKey), existing = store.intents[store.idempotency[key]]
        if (existing) { if (existing.requestHash !== hash) throw new PaymentExecutionConflictError('Idempotency key is already bound to another payment request.'); return { intent: existing, replayed: true } }
        const timestamp = now()
        const intent: PaymentExecutionIntent = { id: createId(), ownerId, idempotencyKey, requestHash: hash, kind: input.kind, state: 'prepared', asset: token?.symbol ?? 'USDC', ...(token ? { token } : {}), amount: amount(input.amount, token), sourceNetwork: clean(input.sourceNetwork, 30).toLowerCase(), settlementNetwork: clean(input.settlementNetwork, 30).toLowerCase(), destinationType: clean(input.destinationType, 60), metadata: { ...safeMetadata(input.metadata), ...tokenMetadata(token) }, createdAt: timestamp, updatedAt: timestamp }
        store.intents[intent.id] = intent; store.idempotency[key] = intent.id
        const eventKey = `${intent.id}:prepared:${timestamp}`
        store.ledgerOutbox[eventKey] = { eventKey, ownerId: intent.ownerId, executionId: intent.id, rail: intent.kind, state: intent.state, asset: intent.asset, amount: intent.amount, sourceNetwork: intent.sourceNetwork, settlementNetwork: intent.settlementNetwork, metadata: intent.metadata, recordedAt: timestamp }
        return { intent, replayed: false }
      }
      // The legacy two-step path remains authoritative for replays and recovery.
      // A fresh bank order can atomically publish both states to the durable outbox.
      if (input.kind === 'bank_payout' && bankOrder?.resourceId && bankOrder.providerReference &&
          durable && !options.mutateDurable && !options.readDurable && appendLedger === appendPocketMoneyLedgerEvent) {
        const {insertExecution,removePublished} = await import('./bank-review-storage.js')
        const fresh = normalizedStore()
        const {intent} = prepare(fresh)
        const timestamp = now()
        const authorized: PaymentExecutionIntent = {...intent, state:'authorized', updatedAt:timestamp,
          resourceId:clean(bankOrder.resourceId,180), providerReference:clean(bankOrder.providerReference,180)}
        fresh.intents[intent.id]=authorized
        const prepared = Object.values(fresh.ledgerOutbox)[0]
        const eventKey = intent.id+':authorized:'+timestamp
        fresh.ledgerOutbox[eventKey] = {...prepared, state:'authorized', eventKey, recordedAt:timestamp,
          resourceId:authorized.resourceId, providerReference:authorized.providerReference}
        const outbox = JSON.stringify(fresh.ledgerOutbox)
        const saved = await queryDurablePostgres(insertExecution, [storeKey,JSON.stringify(fresh.intents),
          JSON.stringify(fresh.idempotency),outbox,intent.id,scope(ownerId,input.kind,idempotencyKey)])
        if (saved.rowCount === 1) {
          for (const event of Object.values(fresh.ledgerOutbox)) await appendLedger(event)
          await queryDurablePostgres(removePublished,[storeKey,Object.keys(fresh.ledgerOutbox),outbox])
          return {intent:authorized,replayed:false}
        }
      }
      const result = await mutate(prepare)
      await flushLedgerOutbox()
      return result
    },
    async get(ownerId: string, intentId: string) { const intent = (await readStore()).intents[intentId]; return intent?.ownerId === ownerId ? intent : undefined },
    async findByIdempotency(ownerId: string, kind: PaymentExecutionKind, idempotencyKey: string) {
      const lookup = scope(clean(ownerId, 180), kind, clean(idempotencyKey, 160))
      if (kind === 'bank_payout' && durable && !options.readDurable && !options.mutateDurable) {
        const id = await readDurableJson<string>(storeKey,['idempotency',lookup])
        if (!id) return undefined
        const saved = await readDurableJson<Store['intents'][string]>(storeKey,['intents',id])
        if (!saved || saved.ownerId !== clean(ownerId,180) || saved.kind !== kind) throw Error('Could not verify the earlier payout.')
        return saved
      }
      const store = await readStore()
      const intentId = store.idempotency[lookup]
      const intent = store.intents[intentId]
      return intent?.ownerId === clean(ownerId, 180) && intent.kind === kind ? intent : undefined
    },
    async findByResource(ownerId: string, resourceId: string, kind?: PaymentExecutionKind) {
      return Object.values((await readStore()).intents).find(intent => intent.ownerId === ownerId && intent.resourceId === resourceId && (!kind || intent.kind === kind))
    },
    async findByResourceAnyOwner(resourceId: string, kind: PaymentExecutionKind) {
      return Object.values((await readStore()).intents).find(intent => intent.resourceId === resourceId && intent.kind === kind)
    },
    async listOwned(ownerId: string, kinds?: PaymentExecutionKind[], states?: PaymentExecutionState[]) {
      return Object.values((await readStore()).intents)
        .filter(intent => intent.ownerId === ownerId
          && (!kinds?.length || kinds.includes(intent.kind))
          && (!states?.length || states.includes(intent.state)))
        .sort((a, b) => b.updatedAt - a.updatedAt)
    },
    async listUnresolved(limit = 250) {
      const unresolved: PaymentExecutionState[] = ['prepared', 'authorized', 'submitted', 'processing', 'needs_review']
      return Object.values((await readStore()).intents)
        .filter(intent => unresolved.includes(intent.state))
        .sort((a, b) => a.updatedAt - b.updatedAt)
        .slice(0, Math.max(1, Math.min(Math.trunc(limit), 1000)))
    },
    async listByMetadata(key: string, value: string, kinds?: PaymentExecutionKind[]) {
      const normalizedKey = clean(key, 60)
      const normalizedValue = clean(value, 240).toLowerCase()
      if (!normalizedKey || !normalizedValue) return []
      return Object.values((await readStore()).intents)
        .filter(intent => (!kinds?.length || kinds.includes(intent.kind))
          && String(intent.metadata[normalizedKey] ?? '').toLowerCase() === normalizedValue)
        .sort((a, b) => b.updatedAt - a.updatedAt)
    },
    async update(input: UpdateInput) {
      // This exception requires current, integrity-verified checkout truth; a
      // caller flag or transaction hash alone cannot reopen an expired intent.
      const expiredCandidate=input.reconcileExpiredCheckout?(await readStore()).intents[input.intentId]:undefined
      const verified=expiredCandidate?.resourceId?await (options.readVerifiedCheckout||(async id=>(await import('../hosted-checkouts.js')).readVerifiedHostedCheckoutRecord(id,{allowExpiredForReconciliation:true})))(expiredCandidate.resourceId):null
      const result = await mutate(store => {
        const current = store.intents[input.intentId]
        if (!current || current.ownerId !== input.ownerId) throw new PaymentExecutionNotFoundError('Payment execution was not found.')
        if (input.expectedState && current.state !== input.expectedState) return current
        const payment=verified?.payment
        const confirmed=Date.parse(payment?.confirmedAt||'')
        const recover=Boolean(input.reconcileExpiredCheckout&&current.state==='expired'&&current.failureCode==='CHECKOUT_EXPIRED'&&input.state==='submitted'&&['hosted_checkout','service_funding'].includes(current.kind)&&verified?.id===current.resourceId&&current.ownerId===`partner:${verified?.partnerId}`&&payment?.status==='paid'&&payment.txHash===current.transactionHash&&payment.amount===current.amount&&Number.isFinite(confirmed)&&confirmed>=Date.parse(verified!.createdAt)&&confirmed<=Date.parse(verified!.expiresAt))
        if (input.state && input.state !== current.state && !recover && !transitions[current.state].includes(input.state)) throw new PaymentExecutionConflictError(`Payment execution cannot move from ${current.state} to ${input.state}.`)
        const next: PaymentExecutionIntent = { ...current, ...(input.state ? { state: input.state } : {}), ...(input.resourceId ? { resourceId: clean(input.resourceId, 180) } : {}), ...(input.providerReference ? { providerReference: clean(input.providerReference, 180) } : {}), ...(input.transactionHash ? { transactionHash: clean(input.transactionHash, 180) } : {}), ...(input.failureCode ? { failureCode: clean(input.failureCode, 80) } : {}), metadata: { ...current.metadata, ...safeMetadata(input.metadata), ...tokenMetadata(current.token) }, ...(recover?{failureCode:undefined}:{}), updatedAt: now() }
        store.intents[next.id] = next
        const eventKey = `${next.id}:${next.state}:${next.updatedAt}`
        store.ledgerOutbox[eventKey] = { eventKey, ownerId: next.ownerId, executionId: next.id, rail: next.kind, state: next.state, asset: next.asset, amount: next.amount, sourceNetwork: next.sourceNetwork, settlementNetwork: next.settlementNetwork, resourceId: next.resourceId, providerReference: next.providerReference, transactionHash: next.transactionHash, failureCode: next.failureCode, metadata: next.metadata, recordedAt: next.updatedAt }
        return next
      })
      await flushLedgerOutbox()
      return result
    },
  }
}
export type PaymentExecutionRepository = ReturnType<typeof createPaymentExecutionRepository>
export const paymentExecutionRepository = createPaymentExecutionRepository()
