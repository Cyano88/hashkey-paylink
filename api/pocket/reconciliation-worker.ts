import {readCheckoutExpiryEvidence,canExpireUnusedCheckout} from './checkout-expiry-evidence.js'
import {readStockCheckout} from '../hosted-stock-checkouts.js'
import {readBscCheckout} from '../hosted-bsc-checkouts.js'
import {reconcileBscInboundBridge} from './bsc-inbound-bridge.js'
import {reconcileBscOutboundBridges} from './bsc-outbound-bridge.js'
import {reconcileBscSwaps} from './bsc-service.js'
import {reconcileNativeSolanaSwap} from './native-solana-swap-reconciliation.js'
import {reconcileNativeEvmSwap} from './native-evm-swap-reconciliation.js'
import {reconcileCashConversion} from './cash-conversion-reconciliation.js'
import {reconcileWorldCashWithdrawalRecord} from './world-cash-withdrawal.js'
import {reconcileBaseStock} from './base-stock-reconciliation.js'
import {reconcileWorldOrder} from './world-prediction-reconciliation.js'
import {reconcileNativeSend} from './native-send-reconciliation.js'
import {reconcileXLayerOutboundBridge} from './xlayer-sponsorship.js'
import {checkXLayerBillingCoverage} from './xlayer-billing-guard.js'
import {createBackgroundBillingAudit} from './background-billing-audit.js'
import {createRecoveryBackoff} from './recovery-backoff.js'
import {reconcileUsdtBridge} from './usdt-bridge.js'
import {reconcileXLayerBridge} from './xlayer-bridge.js'
import type { Request, Response } from 'express'
import { sendTransactionalEmail } from '../email-provider.js'
import { reconcilePaycrestOrderPayment } from '../paycrest-reconcile.js'
import { listUnresolvedCirclePocketActions, recordCirclePocketAction } from '../circle-pocket-action-journal.js'
import { mutateDurableJson } from '../render-durable-store.js'
import { readVerifiedHostedCheckoutRecord } from '../hosted-checkouts.js'
import { getDepositStatus } from '../polymarket-bridge.js'
import { requireAdminSecret } from '../security.js'
import { reconcilePocketBillExecutionByResource } from './bills.js'
import { isCircleBridgeComplete, readCircleBridgeStatus } from './circle-bridge-status.js'
import { expireHostedCheckoutExecution, syncHostedCheckoutExecution } from './hosted-checkout-payment-executions.js'
import { appendPocketMoneyLedgerEvent } from './money-ledger.js'
import { paymentExecutionRepository, type PaymentExecutionIntent, type PaymentExecutionRepository, type PaymentExecutionState } from './payment-execution-intents.js'
import { paymentApprovalTimeoutMs, submittedReviewThresholdMs, unsignedApprovalExpired } from './payment-timeouts.js'

const scheduledBillingAudit = createBackgroundBillingAudit(() => checkXLayerBillingCoverage(undefined,{reuseReceipts:true}))
const scheduledExecutionRecovery = createRecoveryBackoff()

type ItemResult = { id: string; kind: string; result: 'reconciled' | 'unchanged' | 'review' | 'error'; message?: string }
type AlertState = { lastSentAt: number; signature: string }
type Dependencies = {
  reconcileBscInbound:typeof reconcileBscInboundBridge
  reconcileBscOutbound:typeof reconcileBscOutboundBridges
  reconcileBsc:typeof reconcileBscSwaps
  reconcileCash:typeof reconcileCashConversion
  reconcileWorldCashWithdrawal:typeof reconcileWorldCashWithdrawalRecord
  reconcileBaseStock:typeof reconcileBaseStock
  reconcileWorldOrder:typeof reconcileWorldOrder
  reconcileSolanaSwap:typeof reconcileNativeSolanaSwap
  reconcileNativeSwap: typeof reconcileNativeEvmSwap
  reconcileNative: typeof reconcileNativeSend
  auditXLayerBilling:() => Promise<void>
  executions: PaymentExecutionRepository
  reconcilePaycrest: typeof reconcilePaycrestOrderPayment
  reconcileBill: typeof reconcilePocketBillExecutionByResource
  checkoutExpiryEvidence: typeof readCheckoutExpiryEvidence
  readStockCheckout: typeof readStockCheckout
  readBscCheckout: typeof readBscCheckout
  readCheckout: typeof readVerifiedHostedCheckoutRecord
  syncCheckout: typeof syncHostedCheckoutExecution
  expireCheckout: typeof expireHostedCheckoutExecution
  readPolymarketFunding: typeof getDepositStatus
  listBridges: typeof listUnresolvedCirclePocketActions
  reconcileUsdt: typeof reconcileUsdtBridge
  reconcileXLayerOutbound: typeof reconcileXLayerOutboundBridge
  reconcileXLayer: typeof reconcileXLayerBridge
  readBridge: typeof readCircleBridgeStatus
  recordAction: typeof recordCirclePocketAction
  appendLedger: typeof appendPocketMoneyLedgerEvent
  sendEmail: typeof sendTransactionalEmail
  mutateDurable: typeof mutateDurableJson
  now: () => number
}

const ALERT_STORE_KEY = (process.env.POCKET_RECONCILIATION_ALERT_STORE_KEY ?? 'hashpaylink:pocket-reconciliation-alerts:v1').trim()
let inFlight: Promise<Awaited<ReturnType<typeof runPocketReconciliation>>> | null = null

function errorText(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim().slice(0, 240)
}

const allowed: Record<PaymentExecutionState, PaymentExecutionState[]> = {
  prepared: ['authorized', 'failed', 'expired', 'needs_review'], authorized: ['submitted', 'failed', 'expired', 'needs_review'],
  submitted: ['processing', 'completed', 'failed', 'needs_review'], processing: ['completed', 'failed', 'needs_review'],
  completed: [], failed: [], expired: [], needs_review: ['submitted', 'processing', 'completed', 'failed'],
}

async function advance(repository: PaymentExecutionRepository, intent: PaymentExecutionIntent, target: PaymentExecutionState, reference: Partial<PaymentExecutionIntent>) {
  let current = intent
  const path: PaymentExecutionState[] = target === 'completed' ? ['authorized', 'submitted', 'processing', 'completed']
    : target === 'processing' ? ['authorized', 'submitted', 'processing'] : [target]
  for (const state of path) {
    if (current.state === state || !allowed[current.state].includes(state)) continue
    current = await repository.update({
      ownerId: current.ownerId, intentId: current.id, state, expectedState: current.state,
      providerReference: reference.providerReference, transactionHash: reference.transactionHash,
      failureCode: reference.failureCode, metadata: reference.metadata,
    })
  }
  return current
}

function paycrestTarget(value: unknown): PaymentExecutionState | null {
  const status = String(value ?? '').trim().toLowerCase()
  if (status === 'settled' || status === 'validated') return 'completed'
  if (status === 'refunded' || status === 'failed' || status === 'cancelled' || status === 'canceled') return 'failed'
  if (status === 'expired') return 'expired'
  if (['deposited', 'pending', 'fulfilling', 'fulfilled', 'settling', 'refunding'].includes(status)) return 'processing'
  return null
}

function providerWindowExpired(order: any, intent: PaymentExecutionIntent, now: number) {
  if (intent.kind !== 'bank_payout' || (intent.state !== 'prepared' && intent.state !== 'authorized')) return false
  if (order?.tx_hash || intent.transactionHash) return false
  const validUntil = Date.parse(String(order?.valid_until ?? order?.validUntil ?? ''))
  return Number.isFinite(validUntil) && validUntil <= now
}

async function reconcileExecution(intent: PaymentExecutionIntent, dependencies: Dependencies): Promise<ItemResult> {
  if(intent.kind==='bank_payout'&&intent.metadata?.funding==='gateway-direct'&&intent.resourceId){
    const {reconcileDirect}=await import('./gateway-bank-pilot.mjs')
    const r=await reconcileDirect(intent.ownerId,intent.resourceId)
    return {id:intent.id,kind:intent.kind,result:['settled','refunded'].includes(r.state)?'reconciled':'unchanged'}
  }
  if (intent.kind === 'bank_payout' || intent.kind === 'pos_settlement') {
    if (!intent.resourceId) return { id: intent.id, kind: intent.kind, result: 'review', message: 'Missing Paycrest order reference.' }
    const result = await dependencies.reconcilePaycrest(intent.resourceId, { allowTerminalScan: true, fundingTxHash: intent.transactionHash })
    if (!result.order) {
      if (dependencies.now()-intent.createdAt>24*60*60_000 && intent.state!=='needs_review') await advance(dependencies.executions,intent,'needs_review',{failureCode:'PAYOUT_RECORD_UNAVAILABLE'})
      return { id: intent.id, kind: intent.kind, result: 'review', message: 'Paycrest order is unavailable; preserve execution for review.' }
    }
    const target = paycrestTarget(result.order.status)
    if (!target) return { id: intent.id, kind: intent.kind, result: 'unchanged' }
    if (String(result.order.status ?? '').trim().toLowerCase() === 'pending' && !result.order.tx_hash && !intent.transactionHash) {
      if (providerWindowExpired(result.order, intent, dependencies.now())) {
        await advance(dependencies.executions, intent, 'expired', {
          providerReference: result.order.paycrest_order_id,
          failureCode: 'PAYOUT_WINDOW_EXPIRED',
          metadata: { providerStatus: String(result.order.status ?? ''), closureReason: 'authorization_window_expired' },
        })
        return { id: intent.id, kind: intent.kind, result: 'reconciled', message: 'Unused payout window expired.' }
      }
      return { id: intent.id, kind: intent.kind, result: 'unchanged', message: 'Waiting for user payment authorization.' }
    }
    await advance(dependencies.executions, intent, target, {
      providerReference: result.order.paycrest_order_id, transactionHash: result.order.tx_hash,
      failureCode: target === 'failed' ? `PROVIDER_${String(result.order.status).toUpperCase()}` : undefined,
      metadata: { providerStatus: String(result.order.status ?? '') },
    })
    return { id: intent.id, kind: intent.kind, result: 'reconciled' }
  }
  if (intent.kind === 'bill_payment') {
    if (!intent.resourceId) return { id: intent.id, kind: intent.kind, result: 'review', message: 'Missing VTpass intent reference.' }
    const result = await dependencies.reconcileBill(intent.resourceId)
    // Quote expiry applies to unused quotes only. Dispatched orders can settle later.
    if (!result.intent.serviceCash && !result.intent.txHash && !result.intent.submittedTxHash &&
        ['quoted', 'awaiting_payment'].includes(result.intent.state) && result.intent.quoteExpiresAt <= dependencies.now()) {
      await advance(dependencies.executions, intent, 'expired', { failureCode: 'BILL_QUOTE_EXPIRED' })
    }
    return { id: intent.id, kind: intent.kind, result: 'reconciled' }
  }
  if (intent.kind === 'hosted_checkout' || intent.kind === 'service_funding') {
    if (/^chk[bx]_[a-f0-9]{24}$/.test(intent.resourceId || '')) {
      const record = intent.resourceId!.startsWith('chkb_') ? await dependencies.readBscCheckout(intent.resourceId!,true) : await dependencies.readStockCheckout(intent.resourceId!,true)
      if (!record || 'partner:'+record.partnerId!==intent.ownerId) {
        if(intent.state!=='needs_review')await advance(dependencies.executions,intent,'needs_review',{failureCode:'CHECKOUT_RECORD_UNVERIFIED'})
        return {id:intent.id,kind:intent.kind,result:'review',message:'Signed checkout record is unavailable or ownership does not match.'}
      }
      if(intent.state==='prepared'&&!record.payment&&Date.parse(record.expiresAt)<=dependencies.now()-60_000){
        const evidence=await dependencies.checkoutExpiryEvidence(intent)
        if(canExpireUnusedCheckout(intent,record,evidence,dependencies.now())){
          const closed=await advance(dependencies.executions,intent,'expired',{failureCode:'CHECKOUT_EXPIRED_UNUSED',metadata:{closureReason:'expired_without_submission',evidenceVersion:'checkout-expiry-v1'}})
          return {id:intent.id,kind:intent.kind,result:closed.state==='expired'?'reconciled':'review',message:closed.state==='expired'?'Expired checkout had no submitted payment.':'Execution changed during reconciliation.'}
        }
      }
      // These rails have their own canonical settlement engines. Expiry alone
      // cannot prove that an in-flight user operation never transferred funds.
      return {id:intent.id,kind:intent.kind,result:'review',message:'Requires rail-specific payment reconciliation; no expiry-only closure.'}
    }
    if (!intent.resourceId?.startsWith('chk_')) return { id: intent.id, kind: intent.kind, result: 'unchanged', message: 'No hosted checkout reference.' }
    const checkout = await dependencies.readCheckout(intent.resourceId, { allowExpiredForReconciliation: true })
    if (!checkout) return { id: intent.id, kind: intent.kind, result: 'review', message: 'Signed checkout record is unavailable.' }
    if (!checkout.payment && dependencies.now() >= Date.parse(checkout.expiresAt)) {
      await dependencies.expireCheckout(checkout, dependencies.executions)
      return { id: intent.id, kind: intent.kind, result: 'reconciled' }
    }
    let providerCompleted = false
    if (intent.kind === 'service_funding' && checkout.providerFunding?.provider === 'polymarket') {
      const bridge = await dependencies.readPolymarketFunding(checkout.providerFunding.depositAddress)
      const createdAt = Date.parse(checkout.createdAt)
      providerCompleted = bridge.transactions.some(item => (
        ['COMPLETE', 'COMPLETED'].includes(String(item.status ?? '').trim().toUpperCase())
        && (!item.createdTimeMs || item.createdTimeMs >= createdAt)
      ))
    }
    await dependencies.syncCheckout(checkout, undefined, { providerCompleted })
    return { id: intent.id, kind: intent.kind, result: 'reconciled' }
  }
  return { id: intent.id, kind: intent.kind, result: 'unchanged', message: 'No authoritative provider adapter is registered.' }
}

async function reconcileBridges(dependencies: Dependencies, limit: number): Promise<ItemResult[]> {
  const records = await dependencies.listBridges('wallet.bridge', limit)
  return Promise.all(records.map(async record => {
    const source = record.metadata?.source
    const destination = record.metadata?.destination
    const txHash = record.metadata?.txHash || record.resourceId || ''
    if ((source !== 'base' && source !== 'arbitrum' && source !== 'solana' && source !== 'ethereum' && source !== 'polygon' && source !== 'arc') || !destination || !txHash) {
      return { id: record.id, kind: 'wallet_bridge', result: 'review' as const, message: 'Bridge record is incomplete.' }
    }
    try {
      const provider = await dependencies.readBridge(source, txHash,undefined,{ownerId:record.ownerId,destination,amount:record.metadata?.amount||''})
      if (!isCircleBridgeComplete(provider.status)) return { id: record.id, kind: 'wallet_bridge', result: 'unchanged' as const }
      const updated = await dependencies.recordAction({
        ownerId: record.ownerId, idempotencyKey: record.idempotencyKey, action: record.action, status: 'completed', resourceId: record.resourceId,
        metadata: { ...record.metadata, paymentState: 'confirmed', destinationTxHash: provider.destinationTxHash || '' },
      })
      await dependencies.appendLedger({
        eventKey: `wallet-bridge:${updated.id}:completed:${updated.updatedAt}`, ownerId: updated.ownerId, executionId: updated.id,
        rail: 'wallet_bridge', state: 'completed', asset: 'USDC', amount: updated.metadata?.amount || '0', sourceNetwork: source,
        settlementNetwork: destination, resourceId: updated.id, transactionHash: txHash,
        metadata: { source, destination, paymentState: 'confirmed', destinationTxHash: provider.destinationTxHash || '' }, recordedAt: updated.updatedAt,
      })
      return { id: record.id, kind: 'wallet_bridge', result: 'reconciled' as const }
    } catch (error) {
      return { id: record.id, kind: 'wallet_bridge', result: 'error' as const, message: errorText(error) }
    }
  }))
}

async function reconcileBankPayoutRoutes(dependencies: Dependencies, limit: number): Promise<ItemResult[]> {
  const records = await dependencies.listBridges('bank-withdraw.route', limit)
  const approvalTimeout = paymentApprovalTimeoutMs()
  return Promise.all(records.map(async record => {
    if (record.status === 'started') {
      if (unsignedApprovalExpired({ updatedAt: record.updatedAt, transactionHash: record.metadata?.txHash, now: dependencies.now(), timeoutMs: approvalTimeout })) {
        await dependencies.recordAction({
          ownerId: record.ownerId,
          idempotencyKey: record.idempotencyKey,
          action: record.action,
          status: 'failed',
          resourceId: record.resourceId,
          metadata: { ...(record.metadata ?? {}), paymentState: 'expired', failureCode: 'BRIDGE_APPROVAL_EXPIRED' },
        })
        return { id: record.id, kind: 'bank_payout_route', result: 'reconciled' as const, message: 'Unused bridge approval expired.' }
      }
      return { id: record.id, kind: 'bank_payout_route', result: 'unchanged' as const, message: 'Waiting for user bridge approval.' }
    }
    const source = record.metadata?.source
    const txHash = record.metadata?.txHash || record.resourceId || ''
    if ((source !== 'arbitrum' && source !== 'solana') || !txHash) {
      return { id: record.id, kind: 'bank_payout_route', result: 'review' as const, message: 'Bank payout route is incomplete.' }
    }
    try {
      const provider = await dependencies.readBridge(source, txHash,undefined,{ownerId:record.ownerId,destination:'base',amount:record.metadata?.amount||''})
      if (!isCircleBridgeComplete(provider.status)) {
        return { id: record.id, kind: 'bank_payout_route', result: 'unchanged' as const }
      }
      await dependencies.recordAction({
        ownerId: record.ownerId,
        idempotencyKey: record.idempotencyKey,
        action: record.action,
        status: 'completed',
        resourceId: txHash,
        metadata: {
          ...(record.metadata ?? {}),
          txHash,
          paymentState: 'completed',
          destinationTxHash: provider.destinationTxHash || '',
        },
      })
      return { id: record.id, kind: 'bank_payout_route', result: 'reconciled' as const }
    } catch (error) {
      return { id: record.id, kind: 'bank_payout_route', result: 'error' as const, message: errorText(error) }
    }
  }))
}

async function maybeAlert(results: ItemResult[], stale: PaymentExecutionIntent[], dependencies: Dependencies) {
  const to = String(process.env.POCKET_OPERATIONS_ALERT_EMAIL ?? '').trim()
  if (!to || !stale.length) return false
  const signature = stale.map(item => item.id).sort().join('|')
  const cooldown = Math.max(60_000, Number(process.env.POCKET_RECONCILIATION_ALERT_COOLDOWN_MS ?? 15 * 60_000))
  let send = false
  await dependencies.mutateDurable<AlertState>(ALERT_STORE_KEY, current => {
    if (!current || current.signature !== signature || dependencies.now() - current.lastSentAt >= cooldown) {
      send = true
      return { signature, lastSentAt: dependencies.now() }
    }
    return current
  })
  if (!send) return false
  const counts = new Map<string, number>()
  stale.forEach(item => counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1))
  const byRail = [...counts].map(([rail, count]) => `${rail}: ${count}`).join(', ')
  const errors = results.filter(item => item.result === 'error').length
  try {
    await dependencies.sendEmail({
      to, fromEmail: process.env.ALERT_FROM_EMAIL, fromName: 'Hash PayLink Operations',
      subject: `Pocket reconciliation alert: ${stale.length} stale execution${stale.length === 1 ? '' : 's'}`,
      text: `Pocket has ${stale.length} unresolved executions older than the configured threshold. ${byRail}. Worker errors: ${errors}.`,
      html: `<p>Pocket has <strong>${stale.length}</strong> unresolved executions older than the configured threshold.</p><p>${byRail}</p><p>Worker errors: ${errors}.</p>`,
      context: 'Pocket reconciliation alert',
    })
  } catch (error) {
    await dependencies.mutateDurable<AlertState>(ALERT_STORE_KEY, current => current?.signature === signature
      ? { signature: '', lastSentAt: 0 }
      : current ?? { signature: '', lastSentAt: 0 })
    throw error
  }
  return true
}

export async function runPocketReconciliation(overrides: Partial<Dependencies> = {}) {
  const dependencies: Dependencies = {
    reconcileBscInbound:reconcileBscInboundBridge,
    reconcileBscOutbound:reconcileBscOutboundBridges,
    reconcileBsc:reconcileBscSwaps,
    reconcileCash:record=>reconcileCashConversion(record,{recoverSource:true}),
    reconcileWorldCashWithdrawal:reconcileWorldCashWithdrawalRecord,
    reconcileBaseStock,
    reconcileWorldOrder:reconcileWorldOrder,
    reconcileSolanaSwap:reconcileNativeSolanaSwap,
    reconcileNativeSwap:record=>reconcileNativeEvmSwap(record,{recoverSource:true}),
    reconcileNative:reconcileNativeSend,
    auditXLayerBilling:scheduledBillingAudit,
    executions: paymentExecutionRepository, reconcilePaycrest: reconcilePaycrestOrderPayment,
    checkoutExpiryEvidence:readCheckoutExpiryEvidence, readStockCheckout, readBscCheckout, reconcileBill: reconcilePocketBillExecutionByResource, readCheckout: readVerifiedHostedCheckoutRecord,
    syncCheckout: syncHostedCheckoutExecution, expireCheckout: expireHostedCheckoutExecution,
    readPolymarketFunding: getDepositStatus, listBridges: listUnresolvedCirclePocketActions,
    reconcileUsdt: reconcileUsdtBridge, reconcileXLayer:reconcileXLayerBridge, reconcileXLayerOutbound:reconcileXLayerOutboundBridge, readBridge: readCircleBridgeStatus, recordAction: recordCirclePocketAction, appendLedger: appendPocketMoneyLedgerEvent,
    sendEmail: sendTransactionalEmail, mutateDurable: mutateDurableJson, now: Date.now, ...overrides,
  }
  const limit = Math.max(1, Math.min(Number(process.env.POCKET_RECONCILIATION_BATCH_SIZE ?? 100), 500))
  const intents = await dependencies.executions.listUnresolved(limit)
  const results: ItemResult[] = []
  for (const intent of intents) {
    try { results.push(await scheduledExecutionRecovery(JSON.stringify(intent), () => reconcileExecution(intent, dependencies))) }
    catch (error) { results.push({ id: intent.id, kind: intent.kind, result: 'error', message: errorText(error) }) }
  }
  for(const record of await dependencies.listBridges('wallet.usdt-bridge',Math.min(limit,20))){
    if(!record.metadata?.quoteToken)continue
    try{const result=await dependencies.reconcileUsdt(record.ownerId,record.metadata.quoteToken);results.push({id:record.id,kind:'wallet_bridge',result:result.status==='completed'?'reconciled':result.status==='needs_attention'?'review':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'wallet_bridge',result:'error',message:errorText(error)})}
  }
  results.push(...await reconcileBridges(dependencies, limit))
  for(const record of await dependencies.listBridges('wallet.xlayer-bridge',Math.min(limit,20))){
    if(record.action!=='wallet.xlayer-bridge'||!record.metadata?.quoteToken)continue
    try{const result=await (record.metadata.execution==='privy'?dependencies.reconcileXLayerOutbound:dependencies.reconcileXLayer)(record.ownerId,record.metadata.quoteToken);results.push({id:record.id,kind:'wallet_bridge',result:['completed','refunded'].includes(result.status)?'reconciled':result.status==='needs_attention'?'review':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'wallet_bridge',result:'error',message:errorText(error)})}
  }
  for(const record of await dependencies.listBridges('wallet.native-send',Math.min(limit,20))){
    if(record.action!=='wallet.native-send')continue
    try{const result=await dependencies.reconcileNative(record);results.push({id:record.id,kind:'native_send',result:['completed','failed'].includes(result.status)?'reconciled':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'native_send',result:'error',message:errorText(error)})}
  }
  for(const record of await dependencies.listBridges('wallet.native-swap',Math.min(limit,20))){
    if(record.action!=='wallet.native-swap')continue
    try{const result=await (record.metadata?.network==='solana'?dependencies.reconcileSolanaSwap:dependencies.reconcileNativeSwap)(record);results.push({id:record.id,kind:'native_swap',result:['completed','failed'].includes(result.status)?'reconciled':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'native_swap',result:'error',message:errorText(error)})}
  }
  for(const record of await dependencies.listBridges('wallet.cash-conversion',Math.min(limit,20))){
    if(record.action!=='wallet.cash-conversion')continue
    try{const result=await dependencies.reconcileCash(record);results.push({id:record.id,kind:'cash_conversion',result:['completed','failed'].includes(result.status)?'reconciled':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'cash_conversion',result:'error',message:errorText(error)})}
  }
  for(const record of await dependencies.listBridges('wallet.world-cash-withdrawal',Math.min(limit,20))){
    if(record.action!=='wallet.world-cash-withdrawal')continue
    try{const result=await dependencies.reconcileWorldCashWithdrawal(record);results.push({id:record.id,kind:'world_cash_withdrawal',result:['completed','failed','not_submitted'].includes(result.status)?'reconciled':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'world_cash_withdrawal',result:'error',message:errorText(error)})}
  }
  if(process.env.POCKET_BASE_STOCK_RECONCILIATION==='true'||overrides.reconcileBaseStock){
    try{
      const rows=await dependencies.listBridges('wallet.base-stock',1000)
      const waiting=rows.filter(r=>r.action==='wallet.base-stock'&&r.status==='started'&&r.metadata?.funding==='gateway-stock')
      if(waiting.length){
        const {attachCashDelivery}=await import('./base-stock-legacy.mjs')
        for(const row of waiting.slice(0,limit)){
          try{await attachCashDelivery(row)}
          catch{results.push({id:row.id,kind:'base_stock',result:'error',message:'Stock delivery check unavailable.'})}
        }
      }
      const due=rows.filter(r=>r.action==='wallet.base-stock'&&r.status==='submitted'&&!(Number(r.metadata?.nextStockCheck)>Date.now()))
      await Promise.all(due.slice(0,Math.min(limit,3)).map(async record=>{
        try{results.push({id:record.id,kind:'base_stock',result:await dependencies.reconcileBaseStock(record)})}
        catch{results.push({id:record.id,kind:'base_stock',result:'error',message:'Stock settlement check unavailable.'})}
      }))
    }catch{results.push({id:'base-stock',kind:'base_stock',result:'error',message:'Stock journal unavailable.'})}
  }
  for(const record of await dependencies.listBridges('wallet.world-order',Math.min(limit,20))){
    if(record.action!=='wallet.world-order'||record.metadata?.network!=='solana')continue
    try{const result=await dependencies.reconcileWorldOrder(record);results.push({id:record.id,kind:'world_order',result:['completed','failed','not_submitted','cancelled'].includes(String(result.status))?'reconciled':'unchanged'})}
    catch(error){results.push({id:record.id,kind:'world_order',result:'error',message:errorText(error)})}
  }
  results.push(...await reconcileBankPayoutRoutes(dependencies, limit))
  for(const record of await dependencies.listBridges('wallet.bsc-bridge',Math.min(limit,20))){if(record.metadata?.source!=='bsc'&&record.metadata?.destination==='bsc'&&record.metadata.quoteToken)try{const result=await dependencies.reconcileBscInbound(record.ownerId,record.metadata.quoteToken);results.push({id:record.id,kind:'wallet_bridge',result:['completed','failed','refunded'].includes(result.status)?'reconciled':result.status==='needs_attention'?'review':'unchanged'})}catch(error){results.push({id:record.id,kind:'wallet_bridge',result:'error',message:errorText(error)})}}
  try{const result=await dependencies.reconcileBscOutbound(Math.min(limit,20));if(result.errors)results.push({id:'bsc-outbound-bridges',kind:'wallet_bridge',result:'error',message:result.errors+' bridge status checks failed.'})}catch(error){results.push({id:'bsc-outbound-bridges',kind:'wallet_bridge',result:'error',message:errorText(error)})}
  try { const bsc=await dependencies.reconcileBsc(Math.min(limit,20));if(bsc.checked||bsc.billingChecked)results.push({id:'bsc-swaps',kind:'wallet_swap',result:bsc.unresolved?'review':'reconciled'}) }
  catch(error){results.push({id:'bsc-swaps',kind:'wallet_swap',result:'error',message:errorText(error)})}
  try { await dependencies.auditXLayerBilling() }
  catch(error){results.push({id:'xlayer-sponsorship-billing',kind:'operations',result:'error',message:errorText(error)})}
  const threshold = submittedReviewThresholdMs()
  const remaining = await dependencies.executions.listUnresolved(1000)
  const stale = remaining.filter(intent => dependencies.now() - intent.updatedAt > threshold)
  let alerted = false
  try { alerted = await maybeAlert(results, stale, dependencies) }
  catch (error) { results.push({ id: 'operations-alert', kind: 'operations', result: 'error', message: errorText(error) }) }
  return {
    ok: results.every(item => item.result !== 'error'), processed: results.length,
    reconciled: results.filter(item => item.result === 'reconciled').length,
    unchanged: results.filter(item => item.result === 'unchanged').length,
    review: results.filter(item => item.result === 'review').length,
    errors: results.filter(item => item.result === 'error').length, stale: stale.length, alerted, results,
  }
}

export function drainPocketReconciliation() {
  if (!inFlight) inFlight = runPocketReconciliation().finally(() => { inFlight = null })
  return inFlight
}

export async function pocketReconciliationHandler(req: Request, res: Response) {
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' })
  if (!requireAdminSecret(req, res)) return
  try {
    const result = await drainPocketReconciliation()
    return res.status(result.ok ? 200 : 207).json(result)
  } catch (error) {
    return res.status(503).json({ ok: false, error: errorText(error) })
  }
}
