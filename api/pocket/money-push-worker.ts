import {marketEvents,readMarketEvents,marketNotice,deferMarketPush} from './polymarket-activity.js'
import {stockDisplay} from './base-stock-display.js'
import {cashSendHistory} from './gateway-send-history.js'
import {gatewayCashNotice,markCashWithdrawals,cashTransferNotice} from './gateway-cash-notification.js'
import {localCurrencyProfileRepository} from '../local-currency-profile.js'
import {readPocketPaycrestQuote} from './fx-quote.js'
import {cashNotificationBody} from './cash-notification-body.js'
import {selectPocketPushOwners} from './fair-owner-batch.js'
import {readWalletEventPushes,acknowledgeWalletEventPushes} from './wallet-event-push.js'
import {readDeferredTransferPushes,saveDeferredTransferPushes} from './deferred-transfer-push.js'
import {readBscWalletActivity} from './bsc-wallet-activity.js'
import {exchangeTransferDisposition} from './exchange-transfer-notifications.js'
import {readBscWallet} from './bsc-wallet.js'
import {reconcileXLayerOutboundBridge} from './xlayer-sponsorship.js'
import { readPocketNotificationActivity } from './activity.js'
import { reconcileUsdtBridge } from './usdt-bridge.js'
import { reconcileXLayerBridge } from './xlayer-bridge.js'
import { pocketMoneyNotification } from '../../src/pocket/lib/pocketMoneyNotification.js'
import { mergePocketActivityRows } from '../../src/pocket/lib/pocketActivitySnapshot.js'
import { listCirclePocketActions } from '../circle-pocket-action-journal.js'
import { findEvmUsdcTransfer, normalizeEvmUsdcChain } from '../usdc-transfer-verify.js'
import { pocketRequestRepository } from './request-store.js'
import { deliveredPocketPushEvents, listPocketPushOwners, pocketPushConfigured, sendPocketPush } from './push-devices.js'
import { findSolanaUsdcTransfer, readPocketLinkedWalletAddresses, readPocketWalletChainActivity } from './wallet-chain-activity.js'

const NETWORK_LABELS: Record<string, string> = { base: 'Base', arbitrum: 'Arbitrum', solana: 'Solana', arc: 'Arc' }
let inFlight: Promise<Awaited<ReturnType<typeof runPocketMoneyPushWorker>>> | null = null
const acceptedRecoveryAttemptAt = new Map<string, number>()
const ACCEPTED_RECOVERY_BACKOFF_MS = 10 * 60_000

type Dependencies = {
  readDisplayCurrency(ownerId:string):Promise<'USDC'|'NGN'|'UGX'|undefined>
  readCashRate:typeof readPocketPaycrestQuote
  readEventPushes:typeof readWalletEventPushes
  acknowledgeEventPushes:typeof acknowledgeWalletEventPushes
  readDeferred: typeof readDeferredTransferPushes
  saveDeferred: typeof saveDeferredTransferPushes
  configured: () => boolean
  selectOwners: typeof selectPocketPushOwners
  listOwners: typeof listPocketPushOwners
  readActivity: typeof readPocketWalletChainActivity
  readWallets: typeof readPocketLinkedWalletAddresses
  listActions: typeof listCirclePocketActions
  listRequests: typeof pocketRequestRepository.listFor
  markRequestPaid: typeof pocketRequestRepository.markPaid
  findEvm: typeof findEvmUsdcTransfer
  findSolana: typeof findSolanaUsdcTransfer
  sendPush: typeof sendPocketPush
  readMarkets:typeof readMarketEvents
  stockFees(owner:string):Promise<Set<string>>
  cashSends(owner:string):Promise<Awaited<ReturnType<typeof cashSendHistory>>>
  cashEvents(owner:string):Promise<Record<string,unknown>[]>
  readContext: typeof readPocketNotificationActivity
  reconcileUsdt: typeof reconcileUsdtBridge
  reconcileXLayerOutbound: typeof reconcileXLayerOutboundBridge
  reconcileXLayer: typeof reconcileXLayerBridge
  now: () => number
}

function actionHashes(records: Awaited<ReturnType<typeof listCirclePocketActions>>) {
  const hashes = new Set<string>()
  for (const record of records) {
    if(record.action==='wallet.base-stock'){
      const hash=record.metadata?.txHash
      if(record.metadata?.network==='base'&&hash&&/^0x[0-9a-f]{64}$/i.test(hash))hashes.add(hash.toLowerCase())
      continue
    }
    if (record.action !== 'wallet.bsc-bridge' && record.action !== 'wallet.bridge' && record.action !== 'wallet.usdt-bridge' && record.action !== 'wallet.xlayer-bridge' && record.action !== 'wallet.swap' && record.action !== 'wallet.native-swap' && record.action !== 'wallet.bsc-swap' && record.action !== 'wallet.cash-conversion' && record.action !== 'bank-withdraw.route' && record.action !== 'gift.sent' && record.action !== 'gift.received') continue
    const candidates = [record.resourceId, record.metadata?.txHash, record.metadata?.destinationTxHash, record.metadata?.refundTxHash]
    candidates.forEach(value => { if (value) hashes.add(String(value).toLowerCase()) })
  }
  return hashes
}

export async function runPocketMoneyPushWorker(overrides: Partial<Dependencies> = {}) {
  const dependencies: Dependencies = {
    readDisplayCurrency:async ownerId=>(await localCurrencyProfileRepository.get(ownerId))?.displayCurrency,
    readCashRate:readPocketPaycrestQuote,
    readEventPushes:readWalletEventPushes,
    acknowledgeEventPushes:acknowledgeWalletEventPushes,
    readDeferred: readDeferredTransferPushes,
    saveDeferred: saveDeferredTransferPushes,
    configured: pocketPushConfigured,
    selectOwners: selectPocketPushOwners,
    listOwners: listPocketPushOwners,
    readActivity: async (owner,options)=>{const [circle,bsc]=await Promise.all([readPocketWalletChainActivity(owner,options),readBscWalletActivity(owner).catch(()=>[])]);return [...circle,...bsc]},
    readWallets: async owner=>{const [circle,bsc]=await Promise.all([readPocketLinkedWalletAddresses(owner),readBscWallet(owner).catch(()=>null)]);return [...circle,...(bsc?[{network:'bsc',walletAddress:bsc.address}]:[])]},
    listActions: listCirclePocketActions,
    listRequests: pocketRequestRepository.listFor,
    markRequestPaid: pocketRequestRepository.markPaid,
    findEvm: findEvmUsdcTransfer,
    findSolana: findSolanaUsdcTransfer,
    sendPush: sendPocketPush,
    stockFees:async owner=>(await import('./base-stock-received.js')).readStockFeeHashes(owner),
    cashSends:async owner=>overrides.readContext?[]:cashSendHistory(owner,undefined,true).then(rows=>markCashWithdrawals(owner,rows)).catch(error=>{if(error?.code==='42P01')return [];throw error}),
    cashEvents:async owner=>overrides.readContext||process.env.POCKET_GATEWAY_ARC_DEPOSIT!=='true'?[]:(await import('./gateway-base-deposits.js')).baseDeposits.cashEvents(owner),
    readContext: readPocketNotificationActivity,
    readMarkets:overrides.readContext?async()=>marketEvents():readMarketEvents,
    reconcileUsdt: reconcileUsdtBridge,
    reconcileXLayer: reconcileXLayerBridge,
    reconcileXLayerOutbound:reconcileXLayerOutboundBridge,
    now: Date.now,
    ...overrides,
  }
  if (!dependencies.configured()) return { ok: true, owners: 0, notifications: 0, errors: 0 }
  const ownerLimit = Math.max(1, Math.min(Number(process.env.POCKET_MONEY_PUSH_OWNER_LIMIT ?? 50), 200))
  const lookbackMs = Math.max(60_000, Math.min(Number(process.env.POCKET_MONEY_PUSH_LOOKBACK_MS ?? 10 * 60_000), 24 * 60 * 60_000))
  const owners = await dependencies.selectOwners(await dependencies.listOwners(), ownerLimit)
  let notifications = 0
  let errors = 0
  const scanOwner = async (ownerId:string) => {
    try {
      let preference:ReturnType<Dependencies['readDisplayCurrency']>|undefined
      const sendNotice=async(notice:NonNullable<ReturnType<typeof pocketMoneyNotification>>)=>{
        const {cashCredit,...payload}=notice
        if(cashCredit){
          preference??=dependencies.readDisplayCurrency(ownerId).catch(()=>undefined)
          const currency=await preference
          const quote=currency==='NGN'||currency==='UGX'?await dependencies.readCashRate('1',currency,'USDC').catch(()=>undefined):undefined
          payload.body=cashNotificationBody(cashCredit,currency,quote,dependencies.now())
        }
        return dependencies.sendPush(ownerId,payload.eventId,payload)
      }
      const cutoff = dependencies.now() - lookbackMs
      // Cash receipts already carry the verified credit. An unrelated wallet scan
      // must not delay their push or age them out during a worker restart.
      const [credits,withdrawals,activity]=await Promise.allSettled([
        dependencies.cashEvents(ownerId),dependencies.cashSends(ownerId),dependencies.readContext(ownerId)
      ])
      const gateway=credits.status==='fulfilled'?credits.value:[]
      const sends=withdrawals.status==='fulfilled'?withdrawals.value:[]
      const context=activity.status==='fulfilled'?activity.value:[]
      // Bank payouts and bills already have provider evidence. Retry before unrelated wallet scans.
      const providerAttempts=new Set<string>()
      const retryProviderNotice=async(n:ReturnType<typeof pocketMoneyNotification>)=>{
        const now=dependencies.now()
        if(!n||!Number.isFinite(n.occurredAt)||n.occurredAt<Math.max(cutoff,now-600_000)||n.occurredAt>now||providerAttempts.has(n.eventId))return
        providerAttempts.add(n.eventId)
        if(await sendNotice(n).catch(()=>false))notifications++
      }
      for(const row of context)if(row.source==='bank-withdraw'||row.source==='bills')await retryProviderNotice(pocketMoneyNotification(row))
      const since = dependencies.now() - 24 * 60 * 60_000
      // Retain history to match wallet transfers, but never replay old cash alerts.
      const cashSince = Math.max(cutoff,dependencies.now()-600_000)
      const cashNotices = [...context.map(pocketMoneyNotification),...gateway.map(gatewayCashNotice)].filter((n): n is NonNullable<typeof n> => !!n?.cashCredit && n.occurredAt >= cashSince && n.occurredAt<=dependencies.now())
      for(const row of sends){const notice=cashTransferNotice(row);if(notice&&notice.occurredAt>=cashSince&&notice.occurredAt<=dependencies.now())cashNotices.push(notice)}
      const cashSent = cashNotices.length && dependencies.sendPush === sendPocketPush
        ? await deliveredPocketPushEvents(ownerId,cashNotices.map(n=>n.eventId)) : new Set<string>()
      for (const notice of cashNotices) {
        if (cashSent.has(notice.eventId)) continue
        if (await sendNotice(notice)) {
          cashSent.add(notice.eventId)
          notifications++
        }
      }
      // Without the full journal we cannot classify raw wallet logs safely.
      if([credits,withdrawals,activity].some(r=>r.status==='rejected'))throw Error('Payment history deferred')
      const [rawRows, wallets, actions, requests] = await Promise.all([
        dependencies.readActivity(ownerId, { timeoutMs: 8_000, limit: 100 }),
        dependencies.readWallets(ownerId),
        dependencies.listActions(ownerId, 500),
        dependencies.listRequests(ownerId),
      ])
      const deferred = await dependencies.readDeferred(ownerId)
      const eventPushes = await dependencies.readEventPushes(ownerId)
      const deferredIds = new Set([...deferred,...eventPushes].map(row=>row.eventId))
      const rows = mergePocketActivityRows([...deferred,...eventPushes],rawRows)
      const ownWallets = new Set(wallets.map(item => item.walletAddress.toLowerCase()))
      const ignoredHashes = actionHashes(actions)
      for(const row of sends)if(row.txHash)ignoredHashes.add(row.txHash.toLowerCase())
      for(const entry of gateway)if(typeof entry.hash==='string')ignoredHashes.add(entry.hash.toLowerCase())
      let notificationContext = context
      // Recover bridge context before generic transfer notifications race it.
      for (const action of actions.filter(item => ['wallet.usdt-bridge','wallet.xlayer-bridge'].includes(item.action) && ['started','submitted'].includes(item.status) && item.metadata?.quoteToken).slice(0, 4)) {
        try {
          const bridge = await (action.action==='wallet.xlayer-bridge'?(action.metadata?.execution==='privy'?dependencies.reconcileXLayerOutbound:dependencies.reconcileXLayer):dependencies.reconcileUsdt)(ownerId, action.metadata!.quoteToken)
          for (const hash of [bridge.txHash, 'destinationTxHash' in bridge?bridge.destinationTxHash:undefined]) if (hash) ignoredHashes.add(hash.toLowerCase())
          if (bridge.status === 'completed'||bridge.status==='refunded') notificationContext = await dependencies.readContext(ownerId)
        } catch { /* The reconciliation worker retries without announcing success. */ }
      }
      // Chain reads and reconciliation can finish after the first journal read.
      // Re-read before delivering any generic money movement notifications.
      const currentActions = await dependencies.listActions(ownerId, 500)
      notificationContext = await dependencies.readContext(ownerId)
      for (const hash of actionHashes(currentActions)) ignoredHashes.add(hash)
      const markets=await dependencies.readMarkets(ownerId)
      for(const movement of markets.rows){
        ignoredHashes.add(movement.txHash.toLowerCase())
        if(movement.ts<cutoff||movement.ts>dependencies.now())continue
        const notice=marketNotice(movement)
        if(notice&&await dependencies.sendPush(ownerId,movement.eventId,notice))notifications++
      }
      const stockEvents=new Set<string>()
      for(const row of currentActions){
        if(row.ownerId!==ownerId||row.action!=='wallet.base-stock')continue
        const m=stockDisplay(row)
        if(m?.network!=='base'||!/^([A-Za-z0-9.-]{1,16})$/.test(m.symbol)||!['buy','sell'].includes(m.side)||
           !/^0x[0-9a-f]{64}$/i.test(m.txHash)||!/^\d{1,13}$/.test(m.settledAt)||
           Number(m.settledAt)<cutoff||Number(m.settledAt)>dependencies.now()||
           !/^[1-9]\d{0,35}$/.test(m.filledStockUnits))continue
        const eventId='base-stock:'+m.txHash.toLowerCase()
        if(stockEvents.has(eventId))continue
        stockEvents.add(eventId)
        const buy=m.side==='buy'
        if(await dependencies.sendPush(ownerId,eventId,{title:buy?'Stock purchased':'Stock sold',
          body:buy?m.symbol+' added to your portfolio.':m.symbol+' sold. USDC added to your stock balance.',
          path:'/activity',tag:'pocket-'+eventId}))notifications++
      }
      // Provider records own payment wording. Suppress the debit, fee logs,
      // refund deposit and every attached funding leg even before delivery.
      for (const row of notificationContext) {
        for (const hash of [row.txHash,row.refundTxHash,row.destinationTxHash,...(row.paymentFunding||[]).flatMap(f=>[f.txHash,f.destinationTxHash])]) if(hash) ignoredHashes.add(hash.toLowerCase())
        if(markets.hashes.has(row.txHash?.toLowerCase())||deferMarketPush(row,markets,dependencies.now()))continue
        const notice=pocketMoneyNotification(row)
        if(row.source==='bank-withdraw'||row.source==='bills'){await retryProviderNotice(notice);continue}
        if(notice && !cashSent.has(notice.eventId) && notice.occurredAt>=(notice.cashCredit?cashSince:cutoff) && await sendNotice(notice))notifications++
      }
      const isConfirmedMoney = (row: (typeof rows)[number]) => {
        const source = String(row.source ?? '').toLowerCase()
        return (source === 'wallet-deposit' || source === 'wallet-withdrawal')
          && String(row.paycrestStatus ?? '').toLowerCase() === 'confirmed'
          && Boolean(row.txHash)
          && row.ts>=since && row.ts<=dependencies.now()
          && (deferredIds.has(row.eventId) || row.ts >= (row.chain==='bsc'?dependencies.now()-24*60*60_000:cutoff))
      }
      const matchingAcceptedRequest = (row: (typeof rows)[number]) => requests.find(request => {
        if(row.chain==='bsc')return false // BNB deposits cannot settle Circle request payments.
        if (row.assetSymbol && row.assetSymbol !== 'USDC') return false
        if (request.status !== 'accepted' || row.ts < request.updatedAt || Number(row.amount) !== Number(request.amount)) return false
        const senderAddress = request.senderAddress?.toLowerCase()
        if (!senderAddress) return false
        if (request.recipientId === ownerId && row.direction === 'out') return row.recipient?.toLowerCase() === senderAddress
        if (request.senderId === ownerId && row.direction === 'in') return row.recipient?.toLowerCase() === senderAddress
        return false
      })
      const reconciledRequestIds = new Set<string>()
      for (const row of rows.filter(isConfirmedMoney)) {
        const request = matchingAcceptedRequest(row)
        if (!request || request.recipientId !== ownerId || !row.txHash) continue
        const paid = await dependencies.markRequestPaid(ownerId, request.id, row.txHash)
        reconciledRequestIds.add(request.id)
        ignoredHashes.add(row.txHash.toLowerCase())
        await Promise.allSettled([
          dependencies.sendPush(paid.senderId, `request-paid-received:${paid.id}`, { title: 'Request paid', body: `${paid.amount} USDC received for ${paid.title||'your request'}.`, path: '/activity?receipt='+encodeURIComponent(paid.eventId), tag: `pocket-request:${paid.id}` }),
          dependencies.sendPush(paid.recipientId, `request-paid-sent:${paid.id}`, { title: 'Request paid', body: `Your ${paid.amount} USDC request payment was successful.`, path: '/activity?receipt='+encodeURIComponent(paid.eventId), tag: `pocket-request:${paid.id}` }),
        ])
        notifications += 2
      }
      for (const request of requests.filter(item => item.status === 'accepted' && item.recipientId === ownerId).slice(0, 4)) {
        if (reconciledRequestIds.has(request.id) || !request.senderAddress) continue
        const recoveryKey = `${ownerId}:${request.id}`
        const lastAttempt = acceptedRecoveryAttemptAt.get(recoveryKey) ?? 0
        if (dependencies.now() - lastAttempt < ACCEPTED_RECOVERY_BACKOFF_MS) continue
        acceptedRecoveryAttemptAt.set(recoveryKey, dependencies.now())
        try {
          const network = request.network === 'multi' ? 'base' : request.network
          const payerWallet = wallets.find(wallet => wallet.network === network)?.walletAddress
          if (!payerWallet) continue
          const match = network === 'solana'
            ? await dependencies.findSolana({ payer: payerWallet, recipient: request.senderAddress, amount: request.amount, notBefore: request.updatedAt })
            : await dependencies.findEvm({
                chain: normalizeEvmUsdcChain(network)!,
                payer: payerWallet,
                recipient: request.senderAddress,
                minAmount: request.amount,
                exactAmount: true,
                notBefore: new Date(request.updatedAt).toISOString(),
                notAfter: new Date(dependencies.now() + 120_000).toISOString(),
                lookbackBlocks: 43_200n,
                chunkSize: 3_600n,
              })
          if (!match?.txHash) continue
          const paid = await dependencies.markRequestPaid(ownerId, request.id, match.txHash)
          ignoredHashes.add(match.txHash.toLowerCase())
          reconciledRequestIds.add(request.id)
          acceptedRecoveryAttemptAt.delete(recoveryKey)
          await Promise.allSettled([
            dependencies.sendPush(paid.senderId, `request-paid-received:${paid.id}`, { title: 'Request paid', body: `${paid.amount} USDC received for ${paid.title||'your request'}.`, path: '/activity?receipt='+encodeURIComponent(paid.eventId), tag: `pocket-request:${paid.id}` }),
            dependencies.sendPush(paid.recipientId, `request-paid-sent:${paid.id}`, { title: 'Request paid', body: `Your ${paid.amount} USDC request payment was successful.`, path: '/activity?receipt='+encodeURIComponent(paid.eventId), tag: `pocket-request:${paid.id}` }),
          ])
          notifications += 2
        } catch (error) {
          console.warn('[pocket-money-push] accepted request recovery deferred:', error instanceof Error ? error.message : String(error))
        }
      }
      requests.filter(item => item.status === 'paid' && item.transactionHash).forEach(item => ignoredHashes.add(item.transactionHash!.toLowerCase()))
      const waiting: typeof rows = []
      const stockFees=rows.some(row=>row.chain==='base'&&row.direction==='out'&&(!row.assetSymbol||row.assetSymbol==='USDC')&&isConfirmedMoney(row)&&!ignoredHashes.has(row.txHash!.toLowerCase()))
        ?await dependencies.stockFees(ownerId):undefined
      const confirmed = rows.filter(row => {
        if(row.chain==='base'&&row.direction==='out'&&(!row.assetSymbol||row.assetSymbol==='USDC')&&row.txHash&&stockFees?.has(row.txHash.toLowerCase()))return false
        if (!isConfirmedMoney(row) || !row.txHash) return false
        if(markets.hashes.has(row.txHash.toLowerCase()))return false
        // Give an in-flight withdrawal time to record the exact mint hash. A
        // candidate is only deferred; only the actual hash suppresses a deposit.
        if(row.direction==='in'&&row.assetSymbol==='USDC'&&sends.some(s=>
          !s.txHash&&s.activityLabel==='Cash withdrawal'&&s.chain===row.chain&&
          Number(s.amount)===Number(row.amount)&&Math.abs(row.ts-s.ts)<15*60_000&&
          dependencies.now()-s.ts<20*60_000)){
          waiting.push(row);return false
        }
        if(deferMarketPush(row,markets,dependencies.now())){waiting.push(row);return false}
        // Allow durable purchase registration to catch up with chain indexing.
        const disposition=exchangeTransferDisposition(row,currentActions,notificationContext)
        if(disposition==='suppress')return false
        if(disposition==='defer'||dependencies.now()-row.ts<30_000){waiting.push(row);return false}
        if (ignoredHashes.has(row.txHash.toLowerCase()) || matchingAcceptedRequest(row)) return false
        const counterparty = row.direction === 'in' ? row.payer : row.recipient
        return !counterparty || !ownWallets.has(counterparty.toLowerCase())
      })
      const deliveredEventIds=new Set<string>()
      for (const row of confirmed) {
        const notice=pocketMoneyNotification(row)
        if(!notice)continue
        const delivered=await sendNotice(notice)
        if(delivered===true)deliveredEventIds.add(row.eventId)
        notifications += 1
      }
      // Persist unresolved candidates so an unrelated genuine deposit is not lost
      // when an exchange takes longer than the normal scan lookback.
      if(waiting.length||deferred.length)await dependencies.saveDeferred(ownerId,waiting)
      // Ack only delivered or intentionally suppressed events. Failed sends and
      // exchange-classification waits remain durable across scans and restarts.
      const waitingIds=new Set(waiting.map(row=>row.eventId)),confirmedIds=new Set(confirmed.map(row=>row.eventId))
      await dependencies.acknowledgeEventPushes(ownerId,eventPushes.filter(row=>!waitingIds.has(row.eventId)&&(!confirmedIds.has(row.eventId)||deliveredEventIds.has(row.eventId))).map(row=>row.eventId))
    } catch (error) {
      errors += 1
      console.error('[pocket-money-push] owner scan failed:', error instanceof Error ? error.message : String(error))
    }
  }
  // Bound peak load. A slow chain read should not stall every other owner.
  const queue = new Set(owners).values()
  const drain = async () => {
    for(let item=queue.next();!item.done;item=queue.next())await scanOwner(item.value)
  }
  await Promise.all([drain(),drain()])
  return { ok: errors === 0, owners: owners.length, notifications, errors }
}

export function drainPocketMoneyPushWorker() {
  if (!inFlight) inFlight = runPocketMoneyPushWorker().finally(() => { inFlight = null })
  return inFlight
}
