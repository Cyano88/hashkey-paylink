import {directStockReview} from './pocket/base-stock-assets.js'
import {EVM_PLATFORM_TREASURY} from '../src/lib/platformFees.js'
import {assertNoCrossBridgeReservation,walletReservationActions as walletActions} from './pocket/cross-bridge-reservation-guard.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import crypto from 'node:crypto'
import type { CircleKitOperationStore } from './pocket/circle-bridge-operations.js'
import {
  hasRenderDurableStore,
  queryDurablePostgres,
  mutateDurableJson,
  readDurableJson,
  writeDurableJson,
} from './render-durable-store.js'

const JOURNAL_PATH = process.env.CIRCLE_POCKET_ACTION_STORE
  ?? (process.env.DATA_PATH ? `${process.env.DATA_PATH}/circle-pocket-actions.json` : './data/circle-pocket-actions.json')
const JOURNAL_STORE_KEY = (process.env.CIRCLE_POCKET_ACTION_STORE_KEY ?? 'hashpaylink:circle-pocket-actions').trim()
const IS_RENDER = Boolean(process.env.RENDER || process.env.RENDER_SERVICE_ID || process.env.RENDER_EXTERNAL_URL)

export type CirclePocketActionStatus = 'started' | 'submitted' | 'completed' | 'failed' | 'cancelled' | 'not_submitted'
export type CirclePocketActionRecord = {
  id: string
  ownerId: string
  idempotencyKey: string
  action: string
  status: CirclePocketActionStatus
  resourceId?: string
  metadata?: Record<string, string>
  createdAt: number
  updatedAt: number
}

type ActionStore = { actions: Record<string, CirclePocketActionRecord>; circleKit?: Record<string, CircleKitOperationStore> }
type WalletScope = { ownerId: string; network?: string; address?: string }
const actionScope = (record: Pick<CirclePocketActionRecord,'ownerId'|'metadata'>): WalletScope => ({ownerId:record.ownerId,network:record.metadata?.network || record.metadata?.source,address:record.metadata?.walletAddress})
const normalizeAddress = (address: string) => /^0x[0-9a-f]{40}$/i.test(address) ? address.toLowerCase() : address
const sameWallet = (a: WalletScope,b: WalletScope) => a.ownerId===b.ownerId && (!a.network || !b.network || a.network===b.network) && (!a.address || !b.address || normalizeAddress(a.address)===normalizeAddress(b.address))
const pending = (record: CirclePocketActionRecord) => walletActions.has(record.action) && ['started','submitted'].includes(record.status)
const busy = (): never => {throw Object.assign(new Error('Another action from this wallet is still being confirmed. Check Activity before trying again.'),{status:409,code:'wallet_action_pending'})}
function assertNoKitReservation(store: ActionStore, scope: WalletScope) {
  assertNoCrossBridgeReservation(store,scope)
  for (const bucket of Object.values(store.circleKit || {})) for (const op of Object.values(bucket.operations)) {
    if (['cancelled','not_submitted'].includes(op.state) || (op.state==='prepared' && op.quote.expiresAt<=Date.now())) continue
    if (sameWallet(scope,{ownerId:op.ownerId,network:op.quote.wallets.source.network,address:op.quote.wallets.source.address})) busy()
  }
}
let mutationQueue: Promise<void> = Promise.resolve()

async function readStore(): Promise<ActionStore> {
  if (hasRenderDurableStore()) {
    try {
      const durable = await readDurableJson<Partial<ActionStore>>(JOURNAL_STORE_KEY)
      return { ...durable, actions: durable?.actions ?? {} }
    } catch {
      if (IS_RENDER) throw new Error('Durable Pocket action storage failed.')
    }
  }
  if (IS_RENDER) throw new Error('Durable Pocket action storage is not configured.')
  try {
    return JSON.parse(await readFile(JOURNAL_PATH, 'utf8')) as ActionStore
  } catch {
    return { actions: {} }
  }
}

async function writeStore(store: ActionStore) {
  await mkdir(dirname(JOURNAL_PATH), { recursive: true })
  await writeFile(JOURNAL_PATH, JSON.stringify(store, null, 2), 'utf8')
  try {
    await writeDurableJson(JOURNAL_STORE_KEY, store)
  } catch {
    // Local file is the fallback; production should configure DATABASE_URL.
  }
}

async function mutate<T>(fn: (store: ActionStore) => T | Promise<T>) {
  let release!: () => void
  const previous = mutationQueue
  mutationQueue = new Promise<void>(resolve => { release = resolve })
  await previous
  try {
    const store = await readStore()
    const result = await fn(store)
    await writeStore(store)
    return result
  } finally {
    release()
  }
}

async function mutateActionStore<T>(fn: (store: ActionStore) => T | Promise<T>) {
  if (hasRenderDurableStore()) {
    let result!: T
    await mutateDurableJson<Partial<ActionStore>>(JOURNAL_STORE_KEY, async current => {
      const store: ActionStore = { ...current, actions: current?.actions ?? {} }
      result = await fn(store)
      return store
    })
    return result
  }
  return mutate(fn)
}

export async function claimCirclePocketAction(input: {
  ownerId: string
  idempotencyKey: string
  action: string
  metadata?: Record<string, string>
  dedupeAlso?: Array<{metadataKey:string;metadataValue:string;statuses:CirclePocketActionStatus[]}>
  dedupe?: {
    metadataKey: string
    metadataValue: string
    statuses: CirclePocketActionStatus[]
    startedAfter?: number
  }
}) {
  return mutateActionStore(store => {
    const existing = Object.values(store.actions).find(record => (
      record.ownerId === input.ownerId
      && record.idempotencyKey === input.idempotencyKey
      && record.action === input.action
    ))
    if (existing) return { record: existing, claimed: false }
    if (walletActions.has(input.action)) {
      const scope=actionScope(input)
      assertNoKitReservation(store,scope)
      // Same-action deduplication retains its existing route-specific rules.
      // Cross-action claims share this transaction, not a preflight read.
      if (Object.values(store.actions).some(record=>record.action!==input.action && pending(record) && sameWallet(scope,actionScope(record)))) busy()
    }
    const rules = [...(input.dedupe ? [input.dedupe] : []), ...(input.dedupeAlso || [])]
    const conflict = Object.values(store.actions).find(record => (
      record.ownerId === input.ownerId
      && record.action === input.action
      && rules.some(rule => record.metadata?.[rule.metadataKey] === rule.metadataValue
        && rule.statuses.includes(record.status)
        && (record.status !== 'started' || !('startedAfter' in rule) || typeof rule.startedAfter !== 'number' || !rule.startedAfter || record.updatedAt >= rule.startedAfter))
    ))
    if (conflict) return { record: conflict, claimed: false }
    const now = Date.now()
    const record: CirclePocketActionRecord = {
      id: crypto.randomUUID(),
      ownerId: input.ownerId,
      idempotencyKey: input.idempotencyKey,
      action: input.action,
      status: 'started',
      metadata: input.metadata,
      createdAt: now,
      updatedAt: now,
    }
    store.actions[record.id] = record
    return { record, claimed: true }
  })
}

/** Kit reservations and existing action claims use the SAME durable row lock.
 * No provider calls belong in this synchronous mutation callback. */
export async function mutateCircleKitActionStore(key: string, fn: (current: CircleKitOperationStore | undefined) => CircleKitOperationStore) {
  if (!hasRenderDurableStore()) throw Object.assign(new Error('Bridge recovery storage is unavailable.'),{status:503})
  return mutateActionStore(store=>{
    const previous=store.circleKit?.[key]
    const next=fn(structuredClone(previous))
    for (const op of Object.values(next.operations)) {
      const expected='pocket:circle-kit-operations:v1:'+crypto.createHash('sha256').update(op.ownerId).digest('hex')
      if (key!==expected || op.quote.ownerId!==op.ownerId || op.quote.wallets.ownerId!==op.ownerId) throw new Error('Bridge owner mismatch.')
      const old=previous?.operations[op.id]
      if ((!old && op.state==='prepared') || (old?.state==='prepared' && op.state==='submitting')) {
        const scope={ownerId:op.ownerId,network:op.quote.wallets.source.network,address:op.quote.wallets.source.address}
        assertNoCrossBridgeReservation(store,scope)
        if (Object.values(store.actions).some(record=>pending(record) && sameWallet(scope,actionScope(record)))) busy()
      }
    }
    store.circleKit={...store.circleKit,[key]:next}
    return structuredClone(next)
  })
}

export async function readCircleKitActionStore(key: string): Promise<CircleKitOperationStore | undefined> {
  if (!hasRenderDurableStore()) throw Object.assign(new Error('Bridge recovery storage is unavailable.'),{status:503})
  // Earlier Kit code was unmounted. Never silently lose an old draft reservation.
  const legacy=await readDurableJson<CircleKitOperationStore>(key)
  if (legacy && Object.values(legacy.operations).some(op=>!['cancelled','not_submitted'].includes(op.state))) throw Object.assign(new Error('An earlier bridge reservation needs reconciliation.'),{status:409})
  return structuredClone((await readStore()).circleKit?.[key])
}

/** One durable claim owns broadcast. Replays only read the saved transaction. */
export async function claimSolanaCctpBroadcast(input:{ownerId:string;idempotencyKey:string;fingerprint:string;signedTransaction:string;txHash:string}){
 return mutateActionStore(store=>{
  const row=Object.values(store.actions).find(r=>r.ownerId===input.ownerId&&r.idempotencyKey===input.idempotencyKey&&r.action==='reservation.solana-cctp')
  if(!row||row.metadata?.fingerprint!==input.fingerprint)throw Error('Saved Solana bridge approval changed.')
  if(row.metadata.signedTransaction&&(row.metadata.signedTransaction!==input.signedTransaction||row.metadata.txHash!==input.txHash))throw Error('Solana bridge signature changed.')
  if(row.metadata.signedTransaction||!['started','submitted'].includes(row.status))return {claimed:false,record:row}
  row.metadata={...row.metadata,signedTransaction:input.signedTransaction,txHash:input.txHash}
  row.status='submitted';row.updatedAt=Date.now()
  return {claimed:true,record:row}
 })
}

export async function recordCirclePocketAction(input: {
  ownerId: string
  idempotencyKey: string
  action: string
  status: CirclePocketActionStatus
  resourceId?: string
  metadata?: Record<string, string>
}) {
  if (input.action === 'prepare-direct-bank-payout' && input.status === 'completed' && hasRenderDurableStore()) {
    const {appendAudit} = await import('./pocket/bank-review-storage.js')
    const now = Date.now()
    const record = {...input, id: crypto.randomUUID(), createdAt:now, updatedAt:now}
    const match = {ownerId:input.ownerId, idempotencyKey:input.idempotencyKey, action:input.action}
    const saved = await queryDurablePostgres(appendAudit, [JOURNAL_STORE_KEY,record.id,JSON.stringify(record),JSON.stringify(match)])
    if (saved.rowCount === 1) return record
  }
  return mutateActionStore(store => {
    const existing = Object.values(store.actions).find(record => (
      record.ownerId === input.ownerId
      && record.idempotencyKey === input.idempotencyKey
      && record.action === input.action
    ))
    if(['reservation.direct-cctp','reservation.solana-cctp'].includes(input.action)&&existing){
      for(const field of ['approved','fingerprint','source','walletAddress','walletId','intentFingerprint','challengeId','txHash','signedTransaction']) {
        if(existing.metadata?.[field]!==undefined && input.metadata?.[field]!==undefined && existing.metadata[field]!==input.metadata[field]) throw new Error('Bridge reservation evidence cannot change.')
      }
      if(['completed','failed'].includes(existing.status)){
        if(existing.status==='completed'&&input.status==='completed'&&input.metadata?.deliveryRecorded==='true')existing.metadata={...existing.metadata,deliveryRecorded:'true'}
        return existing
      }
      if(['cancelled','not_submitted'].includes(input.status)&&existing.metadata?.txHash)return existing
      if(['cancelled','not_submitted'].includes(existing.status)&&['started','submitted'].includes(input.status)&&!input.metadata?.txHash)return existing
      input.metadata={...existing.metadata,...input.metadata}
    }
    if(input.action==='wallet.swap'&&existing){
      // Cancellation and status reads can race. Persisted transaction evidence wins.
      if(existing.status==='completed'||(existing.status==='failed'&&existing.metadata?.txHash))return existing
      if(['cancelled','not_submitted'].includes(input.status)&&existing.metadata?.txHash)return existing
      if(['cancelled','not_submitted'].includes(existing.status)&&['started','submitted'].includes(input.status)&&!input.metadata?.txHash)return existing
      input.metadata={...existing.metadata,...input.metadata}
    }
    if (input.action.startsWith('gift.') && existing) {
      for (const field of ['txHash','network','amount','giftId']) if (existing.metadata?.[field] !== input.metadata?.[field]) throw new Error('Gift receipt does not match its saved transfer.')
      const oldState = existing.metadata?.state, nextState = input.metadata?.state
      if (['claimed','refunded'].includes(oldState || '') && nextState === 'funded') return existing
      if (['claimed','refunded'].includes(oldState || '') && nextState !== oldState) throw new Error('Gift receipt needs reconciliation.')
    }
    // Background gift reconciliation must not move unchanged receipts to the top.
    if (input.action.startsWith('gift.') && existing && existing.status === input.status && existing.resourceId === input.resourceId) {
      const previous = existing.metadata || {}, next = input.metadata || {}
      if (Object.keys(previous).length === Object.keys(next).length && Object.keys(previous).every(key => previous[key] === next[key])) return existing
    }
    // Bridge recovery can retry after a worker has already finalized the action.
    // Keep terminal state and the event timestamp stable for ledger deduplication.
    if (['wallet.usdt-bridge','wallet.xlayer-bridge','wallet.bsc-bridge','wallet.native-send','wallet.native-swap','wallet.bsc-swap','wallet.bsc-send','wallet.cash-conversion','wallet.world-order','wallet.world-cash-withdrawal'].includes(input.action) && existing) {
      for (const key of ['quoteToken', 'source', 'destination', 'amount']) {
        if (existing.metadata?.[key] !== input.metadata?.[key]) throw new Error('Bridge details do not match the saved transfer.')
      }
      if (existing.status === 'completed' || existing.status === 'failed') {
        // Reconciliation may add chain-confirmed diagnostics to an already
        // terminal World order, but must never change its outcome or signature.
        if(input.action==='wallet.world-order'&&existing.status==='failed'&&input.status==='failed'){
          const metadata={...existing.metadata}
          let changed=false
          for(const key of ['failureReason','actualFeeLamports'])if(!metadata[key]&&input.metadata?.[key]){metadata[key]=input.metadata[key];changed=true}
          if(input.metadata?.failureDetailsCheckedAt&&input.metadata.failureDetailsCheckedAt!==metadata.failureDetailsCheckedAt){metadata.failureDetailsCheckedAt=input.metadata.failureDetailsCheckedAt;changed=true}
          if(changed){existing.metadata=metadata;existing.updatedAt=Date.now()}
        }
        return existing
      }
      // Close/status/submit may race. Only transaction evidence may revive a
      // cancelled approval; a new local submission must lose to cancellation.
      // Serialize identical submit requests in the durable mutation. A second
      // sender could otherwise reject a transaction already sent by the first.
      if (input.action === 'wallet.world-order' && input.status === 'submitted'
        && input.metadata?.broadcastClaim && (existing.metadata?.signedTransaction || existing.metadata?.txHash)
        && input.metadata.broadcastClaim !== existing.metadata.broadcastClaim) return existing
      const rejectedByPreflight = input.action === 'wallet.world-order'
        && existing.status === 'submitted' && input.status === 'not_submitted'
        && !!existing.metadata?.broadcastClaim && !existing.metadata.landerOutcome
        && input.metadata?.broadcastClaim === existing.metadata.broadcastClaim
        && !!existing.metadata.txHash && input.metadata.txHash === existing.metadata.txHash
        && !!existing.metadata.signedTransaction && input.metadata.signedTransaction === existing.metadata.signedTransaction
        && input.metadata.approvalOutcome === 'preflight_rejected'
        && input.metadata.landerOutcome?.startsWith('rpc_error:-32002:')
        && ['price_moved_preflight', 'preflight_failed'].includes(input.metadata.failureReason)
      const expiredWorldWithdrawalWithNoChainSignature = input.action === 'wallet.world-cash-withdrawal'
        && input.status === 'not_submitted'
        && input.metadata?.approvalOutcome === 'signature_not_found_after_blockhash_expiry'
      const expiredWorldOrderWithNoChainSignature = input.action === 'wallet.world-order'
        && input.status === 'not_submitted'
        && input.metadata?.approvalOutcome === 'signature_not_found_after_blockhash_expiry'
      if (['cancelled','not_submitted'].includes(input.status) && (existing.metadata?.txHash || existing.metadata?.signedTransaction) && !expiredWorldWithdrawalWithNoChainSignature && !expiredWorldOrderWithNoChainSignature && !rejectedByPreflight) return existing
      if (['cancelled','not_submitted'].includes(existing.status) && ['started','submitted'].includes(input.status)
        && (input.action === 'wallet.world-order' || input.action === 'wallet.world-cash-withdrawal' || !input.metadata?.txHash || input.metadata?.submissionClaim === 'true')) return existing
      if(['wallet.native-send','wallet.native-swap','wallet.bsc-swap','wallet.bsc-send','wallet.cash-conversion','wallet.world-order','wallet.world-cash-withdrawal'].includes(input.action)){
        for(const key of ['network','walletAddress','recipient','recipientAddress','assetSymbol','toAsset','challengeId','txHash','signedTransaction']){
          if(existing.metadata?.[key] && input.metadata?.[key] !== undefined && existing.metadata[key] !== input.metadata[key])throw new Error('Native transfer evidence cannot change.')
        }
      }
      input.metadata = { ...existing.metadata, ...input.metadata }
      if (existing.status === input.status && Object.keys(input.metadata).every(key => input.metadata?.[key] === existing.metadata?.[key])) return existing
    }
    if (input.action === 'wallet.bridge' && existing) {
      if (existing.metadata?.source !== input.metadata?.source || existing.metadata?.destination !== input.metadata?.destination || existing.metadata?.amount !== input.metadata?.amount) {
        throw new Error('Bridge details do not match the saved transfer.')
      }
      if (existing.metadata?.fundingParent && input.metadata?.fundingParent && existing.metadata.fundingParent !== input.metadata.fundingParent) throw new Error('Bridge is already linked to another payment.')
      if (input.metadata?.fundingParent && !existing.metadata?.fundingParent) {
        existing.metadata = { ...existing.metadata, fundingParent: input.metadata.fundingParent, fundingPayment: input.metadata.fundingPayment }
      }
      if (existing.status === 'completed' || existing.status === 'failed' || existing.status === input.status) return existing
      input.metadata = { ...existing.metadata, ...input.metadata }

    }
    const now = Date.now()
    const record: CirclePocketActionRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      ownerId: input.ownerId,
      idempotencyKey: input.idempotencyKey,
      action: input.action,
      status: input.status,
      resourceId: input.resourceId ?? existing?.resourceId,
      metadata: input.metadata ?? existing?.metadata,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    store.actions[record.id] = record
    return record
  })
}

export async function listCirclePocketActions(ownerId: string, limit = 50, action?: string, unresolvedOnly = false) {
  if (action === 'bank-recipient.preference' && !unresolvedOnly && hasRenderDurableStore()) {
    const {recipientPreferences} = await import('./pocket/bank-recipient-storage.js')
    const {rows} = await queryDurablePostgres<{item:CirclePocketActionRecord}>(recipientPreferences,
      [JOURNAL_STORE_KEY,ownerId,Math.max(1,Math.min(limit,500))])
    return rows.map(row => row.item).filter(record => record.ownerId === ownerId && record.action === action)
  }
  const store = await readStore()
  return Object.values(store.actions)
    .filter(record => record.ownerId === ownerId && (!action || record.action === action) && (!unresolvedOnly || record.status === 'started' || record.status === 'submitted'))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(1, Math.min(limit, 500)))
}

export async function listUnresolvedCirclePocketActions(action: string, limit = 250) {
  const store = await readStore()
  return Object.values(store.actions)
    .filter(record => record.action === action && (record.status === 'started' || record.status === 'submitted'))
    .sort((a, b) => a.updatedAt - b.updatedAt)
    .slice(0, Math.max(1, Math.min(limit, 1000)))
}

export async function findCirclePocketAction(ownerId: string, idempotencyKey: string, action: string) {
  const store = await readStore()
  return Object.values(store.actions).find(record => record.ownerId === ownerId && record.idempotencyKey === idempotencyKey && record.action === action) ?? null
}

// The proof was read outside the journal lock. Recheck the full snapshot before committing it.
type StockExecution={executedAt:string;executionBlock:string;executionStock:string;executionUsdc:string;executionFee:string}
export async function commitBaseStockCheck(snapshot:CirclePocketActionRecord,fill:null|{
  filledStockUnits:string;settledUsdcUnits:string;settledAt:string;platformFeeUsdcUnits:string
},now:number,observation?:StockExecution|null):Promise<'unchanged'|'reconciled'|'review'>{
 return mutateActionStore(store=>applyBaseStockCheck(store,snapshot,fill,now,observation))
}
export function applyBaseStockCheck(store:ActionStore,snapshot:CirclePocketActionRecord,
 fill:Parameters<typeof commitBaseStockCheck>[1],now:number,observation?:StockExecution|null):'unchanged'|'reconciled'|'review'{
   const current=store.actions[snapshot.id],m=current?.metadata
   if(!current||current.action!=='wallet.base-stock'||current.status!=='submitted'||!m||
      current.updatedAt!==snapshot.updatedAt||current.ownerId!==snapshot.ownerId||
      current.idempotencyKey!==snapshot.idempotencyKey||!snapshot.metadata||
      Object.keys(m).length!==Object.keys(snapshot.metadata).length||
      Object.keys(m).some(key=>m[key]!==snapshot.metadata?.[key]))return 'unchanged'
   const attempts=Math.min(10,Number(m.stockChecks||0)+1)
   const duplicate=(fill||observation)&&Object.values(store.actions).some(other=>other.id!==current.id&&
     other.action===current.action&&other.status==='completed'&&
     (m.funding==='gateway-stock'
       ? other.metadata?.cashOrderId?.toLowerCase()===m.cashOrderId.toLowerCase()
       : other.metadata?.userOpHash?.toLowerCase()===m.userOpHash.toLowerCase()))
   if(!fill||duplicate){
     if(observation===null||duplicate){
       for(const k of ['executionBlock','executedAt','executionStock','executionUsdc','executionFee'])delete m[k]
     }else if(observation){
       const {executionBlock,executedAt,executionStock,executionUsdc,executionFee}=observation
       Object.assign(m,{executionBlock,executedAt,executionStock,executionUsdc,executionFee})
     }
     current.metadata={...m,stockChecks:String(attempts),nextStockCheck:String(now+Math.min(1800000,30000*2**(attempts-1)))}
     current.updatedAt=now
     return duplicate||attempts>=6?'review':'unchanged'
   }
   current.metadata={...m,...fill}
   delete current.metadata.nextStockCheck
   delete current.metadata.stockChecks
   if(m.side==='sell')current.metadata.cashReturnStatus='awaiting-deposit'
   current.status='completed'
   current.updatedAt=now
   return 'reconciled'
}

// Stock reviews are private to the server. Never persist a Circle session or signed permit.
export type StockReview = {
 owner:string; orderId:string; operationKey:string; walletId:string; symbol:string; side:'buy'|'sell'
 inputUnits:string; platformFeeUsdcUnits:string; quotedFeeUsdcUnits:string; expiresAt:number
 expected:{taker:string;fromToken:string;toToken:string;fromAmount:string;signerAddress:string;minimumOutputUnits:string;expectedOutputUnits:string;calldataHash:string;permitHash:string}
 display:Record<string,string>; review:unknown; permitChallengeId?:string; executionChallengeId?:string
 stage:'review'|'issuing-permit'|'permit-approval'|'issuing-execution'|'trade-approval'
}
type StockEvent={kind:'correlate';challengeId:string;proof:{state:'not-submitted'}|{state:'failed'}|{state:'submitted';txHash:string;userOpHash:string;execution?:StockExecution}}|{kind:'save';review:StockReview}|{kind:'cancel'|'permit'|'execution'}|
 {kind:'permit-approval'|'trade-approval';challengeId:string}
type ReviewStore=ActionStore & {stockReviews?:Record<string,StockReview>}

export function applyStockEvent(store:ReviewStore,owner:string,id:string,event:StockEvent,now:number,verified:readonly CirclePocketActionRecord[]=[]){
 if(!owner||!/^[0-9a-f-]{36}$/.test(id))throw Error('Invalid stock order')
 const reviews=store.stockReviews??={}
 const active=reviews[id]
 const key='base-stock:'+id
 const record=Object.values(store.actions).find(r=>r.action==='wallet.base-stock'&&r.ownerId===owner&&r.idempotencyKey===key)
 if(event.kind==='save'){
   const r=event.review
   for(const item of Object.values(reviews)){
     if(item.expiresAt<=now&&!['issuing-execution','trade-approval'].includes(item.stage))delete reviews[item.orderId]
   }
   if(active||record||r.owner!==owner||r.orderId!==id||r.stage!=='review'||r.expiresAt<=now||
     Object.values(reviews).filter(v=>v.owner===owner).length>=20)throw Error('Stock review unavailable')
   reviews[id]=structuredClone(r)
   return true
 }
 if(!active||active.owner!==owner)return false
 if(event.kind==='correlate'){
   if(active.stage!=='trade-approval'||!event.challengeId||record?.status!=='started'||!record.metadata||
     record.metadata.challengeId!==event.challengeId||active.executionChallengeId!==event.challengeId)return false
   const proof=event.proof
   if(proof.state==='submitted'){
     if(![proof.txHash,proof.userOpHash].every(h=>/^0x[0-9a-f]{64}$/i.test(h)))return false
     record.metadata.txHash=proof.txHash
     record.metadata.userOpHash=proof.userOpHash
     const x=proof.execution
     if(x&&!Object.values(store.actions).some(other=>other.id!==record.id&&other.action===record.action&&
        other.metadata?.userOpHash?.toLowerCase()===proof.userOpHash.toLowerCase())){
       const {executedAt,executionBlock,executionStock,executionUsdc,executionFee}=x
       Object.assign(record.metadata,{executedAt,executionBlock,executionStock,executionUsdc,executionFee})
     }
     record.status='submitted'
   }else if(proof.state==='failed'){
     if(record.metadata.txHash||record.metadata.userOpHash)return false
     record.status='failed'
   }else record.status='not_submitted'
   record.updatedAt=now
   delete reviews[id]
   return true
 }
 if(event.kind==='cancel'){
   if(!['review','permit-approval'].includes(active.stage))return false
   delete reviews[id]
   return true
 }
 if(event.kind==='permit'){
   if(active.stage!=='review'||active.expiresAt<=now||record)return false
   active.stage='issuing-permit'
   return true
 }
 if(event.kind==='execution'){
   const direct=directStockReview(active.symbol,active.side,active.review)
   if(record||active.stage!==(direct?'review':'permit-approval')||active.expiresAt<=now)return false
   if(direct&&active.expiresAt<=now+5000)return false
   const scope={ownerId:owner,network:'base',address:active.expected.taker}
   assertNoKitReservation(store,scope)
   for(const row of Object.values(store.actions)){
     if(!pending(row)||!sameWallet(scope,actionScope(row)))continue
     // Only the exact snapshots verified outside the transaction qualify.
     if(!direct||row.status!=='submitted'||row.action!=='wallet.base-stock'||
        !verified.some(prior=>prior.id===row.id&&JSON.stringify(prior)===JSON.stringify(row)))busy()
   }
   const actionId=crypto.randomUUID()
   store.actions[actionId]={id:actionId,action:'wallet.base-stock',ownerId:owner,status:'started',
    idempotencyKey:key,createdAt:now,updatedAt:now,metadata:{
     network:'base',symbol:active.symbol,side:active.side,walletId:active.walletId,walletAddress:active.expected.taker,
     ...(direct&&/^[1-9]\d{0,35}$/.test((active.review as {multiplier:string}).multiplier)?{tradeMultiplier:(active.review as {multiplier:string}).multiplier}:{}),
     stockAddress:active.side==='buy'?active.expected.toToken:active.expected.fromToken,
     inputUnits:active.inputUnits,minimumOutputUnits:active.expected.minimumOutputUnits,
     operationKey:active.operationKey,permitHash:active.expected.permitHash,feeTreasury:EVM_PLATFORM_TREASURY
    }}
   active.stage='issuing-execution'
   return true
 }
 if(!('challengeId' in event)||!event.challengeId||event.challengeId.length>256)return false
 if(event.kind==='permit-approval'){
   if(active.stage!=='issuing-permit'||active.expiresAt<=now)return false
   active.permitChallengeId=event.challengeId
 }else{
   if(active.stage!=='issuing-execution'||record?.status!=='started'||!record.metadata)return false
   active.executionChallengeId=event.challengeId
   record.metadata.challengeId=event.challengeId
   record.updatedAt=now
 }
 active.stage=event.kind
 return true
}

export async function stockEvent(owner:string,id:string,event:StockEvent){
 try{return await mutateActionStore(store=>applyStockEvent(store,owner,id,event,Date.now()))}
 catch(error){
   if(event.kind!=='execution'||(error as {code?:string})?.code!=='wallet_action_pending')throw error
   const store:ReviewStore=await readStore()
   const active=store.stockReviews?.[id]
   if(!active||active.owner!==owner||active.stage!=='review'||!directStockReview(active.symbol,active.side,active.review))throw error
   const scope={ownerId:owner,network:'base',address:active.expected.taker}
   const prior=Object.values(store.actions).filter(row=>pending(row)&&sameWallet(scope,actionScope(row)))
   if(prior.length>0){
     if(prior.some(row=>row.action!=='wallet.base-stock'||row.status!=='submitted'||row.metadata?.walletId!==active.walletId||
       row.metadata?.walletAddress?.toLowerCase()!==scope.address.toLowerCase()||!row.metadata?.executionBlock))throw error
     const {verifyIncludedTrade}=await import('./pocket/base-stock-reconciliation.js')
     for(let i=0;i<prior.length;i+=3){
       const ok=await Promise.all(prior.slice(i,i+3).map(row=>verifyIncludedTrade(row).catch(()=>false)))
       if(!ok.every(Boolean))throw error
     }
   }
   return mutateActionStore(current=>{
     const latest=(current as ReviewStore).stockReviews?.[id]
     if(!latest||latest.operationKey!==active.operationKey||latest.expiresAt<=Date.now()+5000)return false
     return applyStockEvent(current,owner,id,event,Date.now(),prior)
   })
 }
}
export async function readStockReview(owner:string,id:string){
 const store:ReviewStore=await readStore()
 const review=store.stockReviews?.[id]
 return review?.owner===owner?review:null
}

// Private server path for Gateway stock purchases. Never accept a receipt or specs from the app.
type CashStockEvent={owner:string;orderId:string;metadata:Record<string,string>;txHash?:string}
export function applyCashStockEvent(store:ActionStore,event:CashStockEvent,now:number){
 const {owner,orderId,metadata:m,txHash}=event
 const key='base-stock:'+orderId
 if(!owner||!/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(orderId)||
    m.funding!=='gateway-stock'||m.side!=='buy'||m.network!=='base'||!m.walletId||!m.walletAddress||
    !/^0x[0-9a-f]{64}$/i.test(m.cashOrderId)||m.txHash||m.userOpHash)return false
 const rows=Object.values(store.actions).filter(r=>r.action==='wallet.base-stock')
 const row=rows.find(r=>r.idempotencyKey===key)
 if(txHash!==undefined){
   if(!row||row.ownerId!==owner||!row.metadata||row.metadata.cashOrderId!==m.cashOrderId||
      !/^0x[0-9a-f]{64}$/i.test(txHash)||BigInt(txHash)===0n)return false
   if(row.status!=='started')return ['submitted','completed'].includes(row.status)&&row.metadata.txHash===txHash
   if(row.metadata.txHash||Object.keys(row.metadata).length!==Object.keys(m).length||
      Object.keys(m).some(k=>row.metadata?.[k]!==m[k]))return false
   row.metadata.txHash=txHash
   row.status='submitted'
   row.updatedAt=now
   return true
 }
 if(row||!Number.isSafeInteger(Number(m.cashDeadline))||Number(m.cashDeadline)*1000<=now)return false
 const hashes=new Set<string>(JSON.parse(m.cashLegs).map((leg:{hash:string})=>leg.hash))
 if(rows.some(r=>r.metadata?.funding==='gateway-stock'&&(r.metadata.cashOrderId===m.cashOrderId||
   JSON.parse(r.metadata.cashLegs).some((leg:{hash:string})=>hashes.has(leg.hash)))))return false
 const scope={ownerId:owner,network:'base',address:m.walletAddress}
 assertNoKitReservation(store,scope)
 if(Object.values(store.actions).some(r=>pending(r)&&sameWallet(scope,actionScope(r))))return false
 const id=crypto.randomUUID()
 store.actions[id]={id,ownerId:owner,idempotencyKey:key,action:'wallet.base-stock',status:'started',
   createdAt:now,updatedAt:now,metadata:{...m}}
 return true
}
export function cashStockEvent(event:CashStockEvent){
 return mutateActionStore(store=>applyCashStockEvent(store,event,Date.now()))
}
