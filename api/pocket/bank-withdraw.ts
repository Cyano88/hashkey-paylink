import { isDatabaseDisconnect } from '../postgres-connection.js'
import {baseStablecoin} from '../../src/lib/baseStablecoins.js'
import {usdtPayoutAllowed} from './usdt-payout-gate.js'
import { forwardPocketRequest } from './forward-request.js'
import {readBankQuote} from './fx-quote.js'
import {reservePocketBankAllowance} from './transfer-allowance.js'
import { normalizePayoutAccount, pocketFiatCurrency, validPayoutCountry } from '../../src/pocket/lib/pocketFiatCorridors.js'
import type { Request, Response } from 'express'
import { createHash } from 'node:crypto'
import { parseUnits } from 'viem'
import { handleNgPos, type BankReviewContext, createNgPosBankReceive, listNgPosHistoryForOwner, ownsNgPosMerchant, listPocketBankRecipients } from '../ng-pos.js'
import { verifyBankUser } from './bank-auth.js'
import type { verifiedPrivyUser, VerifiedLinkUser } from '../privy-circle-link.js'
import { isPocketIdempotencyKey } from '../../src/pocket/lib/pocketSchemas.js'
import { claimCirclePocketAction, listCirclePocketActions, recordCirclePocketAction, type CirclePocketActionRecord } from '../circle-pocket-action-journal.js'
import { paymentExecutionRepository, type PaymentExecutionIntent, type PaymentExecutionRepository } from './payment-execution-intents.js'
import { verifyBankPayoutBeneficiary } from './verified-bank-name.js'
import { isCircleBridgeComplete, readCircleBridgeStatus } from './circle-bridge-status.js'
import { paymentApprovalTimeoutMs, unsignedApprovalExpired } from './payment-timeouts.js'

type LegacyResult = { status: number; body: any }
type BankWithdrawDependencies = {
  verifyUser: typeof verifiedPrivyUser
  createBankReceive: typeof createNgPosBankReceive
  listRecipients: typeof listPocketBankRecipients
  ownsMerchant: typeof ownsNgPosMerchant
  listHistory: typeof listNgPosHistoryForOwner
  invokeLegacy: typeof invokeNgPos
  claimAction: typeof claimCirclePocketAction
  listActions: typeof listCirclePocketActions
  recordAction: typeof recordCirclePocketAction
  executions: PaymentExecutionRepository
  authorizeBankAccount: typeof verifyBankPayoutBeneficiary
  readBridgeStatus: typeof readCircleBridgeStatus
  reserveAllowance: typeof reservePocketBankAllowance
  now: () => number
}

async function invokeNgPos(req: Request, body: Record<string, unknown>, review?: BankReviewContext): Promise<LegacyResult> {
  let status = 200
  let responseBody: unknown
  const response = {
    status(code: number) { status = code; return this },
    json(value: unknown) { responseBody = value; return this },
  } as unknown as Response
  await handleNgPos(forwardPocketRequest(req, body), response, review)
  if (responseBody === undefined) throw Object.assign(new Error('Bank payout provider returned no response.'), { status: 502 })
  return { status, body: responseBody }
}

function text(value: unknown, max = 180) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function usdcUnits(value: unknown) {
  const amount = text(value, 30)
  if (!/^\d+(?:\.\d{1,6})?$/.test(amount)) return null
  try {
    return parseUnits(amount, 6)
  } catch {
    return null
  }
}

export function payoutState(status: unknown) {
  const normalized = text(status, 40).toLowerCase()
  if (normalized === 'settled') return 'sent'
  if (normalized === 'refunded') return 'refunded'
  if (['failed', 'expired', 'cancelled', 'canceled'].includes(normalized)) return 'failed'
  return 'processing'
}

function beneficiaryFingerprint(bankCode: string, accountNumber: string) {
  return createHash('sha256').update(bankCode + ':' + accountNumber).digest('hex')
}

type BankPayoutRoute = ReturnType<typeof routeRecord>
type BankPayoutNextAction = 'ensure_liquidity' | 'wait_bridge' | 'authorize_transfer' | 'provider_processing' | 'done'

function hasSubmittedPayout(order: any, execution?: PaymentExecutionIntent) {
  return Boolean(text(order?.tx_hash) || execution?.transactionHash)
}

function payoutWindowExpired(order: any, execution: PaymentExecutionIntent | undefined, now: number) {
  if (!execution || (execution.state !== 'prepared' && execution.state !== 'authorized')) return false
  if (hasSubmittedPayout(order, execution)) return false
  const validUntil = Date.parse(text(order?.valid_until, 80))
  return Number.isFinite(validUntil) && validUntil <= now
}

function resolvedPayoutState(order: any, execution?: PaymentExecutionIntent) {
  return execution?.state === 'expired' ? 'expired' : payoutState(order?.status)
}

function payoutNextAction(order: any, execution?: PaymentExecutionIntent, route?: BankPayoutRoute): BankPayoutNextAction {
  const state = resolvedPayoutState(order, execution)
  if (state !== 'processing') return 'done'
  const providerStatus = text(order?.status, 40).toLowerCase()
  if (text(order?.tx_hash) || execution?.transactionHash || ['deposited', 'fulfilling', 'fulfilled', 'settling', 'refunding'].includes(providerStatus)) {
    return 'provider_processing'
  }
  if (route?.phase === 'submitted') return 'wait_bridge'
  if (route?.phase === 'completed') return 'authorize_transfer'
  return 'ensure_liquidity'
}

export function publicOrder(order: any, execution?: PaymentExecutionIntent, route?: BankPayoutRoute) {
  return {
    intentId: text(order?.intent_id),
    orderId: text(order?.paycrest_order_id),
    merchantId: text(order?.merchant_id),
    amountNgn: text(order?.amount_ngn),
    fiatCurrency: order?.fiat_currency || 'NGN',
    amountUsdc: text(order?.amount_usdc),
    asset: baseStablecoin(order?.source_token),
    amountAsset: text(order?.amount_usdc),
    network: 'base',
    receiveAddress: text(order?.receive_address),
    txHash: text(order?.tx_hash) || execution?.transactionHash || '',
    // The provider order receives a transaction hash only after Hash PayLink
    // verifies that Base USDC reached Paycrest's quoted receive address.
    // An execution hash alone means Circle submitted a transaction, not that
    // Paycrest has received it.
    handoffVerified: Boolean(text(order?.tx_hash)),
    providerStatus: text(order?.status),
    state: resolvedPayoutState(order, execution),
    bankName: text(order?.bank_name),
    bankLast4: text(order?.bank_last4),
    accountName: text(order?.bank_account_name),
    validUntil: text(order?.valid_until),
    executionId: execution?.id || '',
    executionState: execution?.state || '',
    nextAction: payoutNextAction(order, execution, route),
    route: route ?? null,
  }
}

async function executionForOrder(ownerId: string, order: any, dependencies: BankWithdrawDependencies) {
  return dependencies.executions.findByResource(ownerId, text(order?.intent_id), 'bank_payout')
}

async function syncExecution(ownerId: string, order: any, dependencies: BankWithdrawDependencies) {
  let execution = await executionForOrder(ownerId, order, dependencies)
  if (!execution) return undefined
  if (payoutWindowExpired(order, execution, dependencies.now())) {
    return dependencies.executions.update({
      ownerId,
      intentId: execution.id,
      state: 'expired',
      failureCode: 'PAYOUT_WINDOW_EXPIRED',
      providerReference: text(order?.paycrest_order_id),
      metadata: { providerStatus: text(order?.status), closureReason: 'authorization_window_expired' },
    })
  }
  const state = payoutState(order?.status)
  if (state === 'sent') {
    if (execution.state === 'authorized') execution = await dependencies.executions.update({ ownerId, intentId: execution.id, state: 'submitted', transactionHash: text(order?.tx_hash) })
    if (execution.state === 'submitted' || execution.state === 'processing') execution = await dependencies.executions.update({ ownerId, intentId: execution.id, state: 'completed', providerReference: text(order?.paycrest_order_id), transactionHash: text(order?.tx_hash) })
  } else if (state === 'refunded' && !['failed', 'completed', 'expired', 'needs_review'].includes(execution.state)) {
    execution = await dependencies.executions.update({ ownerId, intentId: execution.id, state: 'failed', failureCode: 'PROVIDER_REFUNDED', providerReference: text(order?.paycrest_order_id) })
  } else if (state === 'processing') {
    if (execution.state === 'authorized' && text(order?.tx_hash)) execution = await dependencies.executions.update({ ownerId, intentId: execution.id, state: 'submitted', transactionHash: text(order?.tx_hash) })
    if (execution.state === 'submitted') execution = await dependencies.executions.update({ ownerId, intentId: execution.id, state: 'processing', providerReference: text(order?.paycrest_order_id) })
  }
  return execution
}

function routeRecord(record: CirclePocketActionRecord | undefined, claimed?: boolean) {
  if (!record || record.action !== 'bank-withdraw.route') return null
  const source = record.metadata?.source
  if (source !== 'arbitrum' && source !== 'solana' && source !== 'arc' && source !== 'ethereum' && source !== 'polygon') return null
  const phase = record.status
  if (phase !== 'started' && phase !== 'submitted' && phase !== 'completed' && phase !== 'failed') return null
  return {
    intentId: record.metadata?.intentId || '',
    phase,
    source,
    destination: 'base',
    amount: record.metadata?.amount || '',
    txHash: record.metadata?.txHash || '',
    ...(claimed !== undefined ? { claimed } : {}),
    updatedAt: record.updatedAt,
  }
}

function routeKey(intentId: string) {
  return `pocket:bank-withdraw-route:${intentId}`
}

async function ownedRoute(identity: VerifiedLinkUser, intentId: string, dependencies: BankWithdrawDependencies) {
  return (await dependencies.listActions(identity.userId, 100)).find(record => (
    record.action === 'bank-withdraw.route'
    && record.idempotencyKey === routeKey(intentId)
  ))
}

async function syncOwnedRoute(identity: VerifiedLinkUser, intentId: string, dependencies: BankWithdrawDependencies) {
  const existing = await ownedRoute(identity, intentId, dependencies)
  if (!existing) return existing
  if (existing.status === 'started' && unsignedApprovalExpired({
    updatedAt: existing.updatedAt,
    transactionHash: existing.metadata?.txHash,
    now: dependencies.now(),
    timeoutMs: paymentApprovalTimeoutMs(),
  })) {
    return dependencies.recordAction({
      ownerId: identity.userId,
      idempotencyKey: existing.idempotencyKey,
      action: existing.action,
      status: 'failed',
      resourceId: existing.resourceId,
      metadata: { ...(existing.metadata ?? {}), paymentState: 'expired', failureCode: 'BRIDGE_APPROVAL_EXPIRED' },
    })
  }
  if (existing.status !== 'submitted') return existing
  const source = existing.metadata?.source
  const txHash = existing.metadata?.txHash || ''
  if ((source !== 'arbitrum' && source !== 'solana' && source !== 'arc' && source !== 'ethereum' && source !== 'polygon') || !txHash) return existing
  const provider = await dependencies.readBridgeStatus(source, txHash,undefined,{ownerId:identity.userId,destination:'base',amount:existing.metadata?.amount||''}).catch(() => null)
  if (!provider) return existing
  if (!isCircleBridgeComplete(provider.status)) return existing
  return dependencies.recordAction({
    ownerId: identity.userId,
    idempotencyKey: existing.idempotencyKey,
    action: existing.action,
    status: 'completed',
    resourceId: txHash,
    metadata: {
      ...(existing.metadata ?? {}),
      txHash,
      paymentState: 'completed',
      destinationTxHash: provider.destinationTxHash || '',
    },
  })
}

async function assertOwnedOrder(req: Request, identity: VerifiedLinkUser, id: string, dependencies: BankWithdrawDependencies) {
  const current = await dependencies.invokeLegacy(req, { action: 'offrampStatus', intent_id: id, refresh: false })
  if (current.status !== 200 || !current.body?.order) throw Object.assign(new Error(current.body?.error || 'Bank payout was not found.'), { status: current.status })
  if (!await dependencies.ownsMerchant(identity.userId, String(current.body.order.merchant_id))) throw Object.assign(new Error('Bank payout does not belong to this Pocket account.'), { status: 403 })
  return current.body.order
}

export function createPocketBankWithdrawHandler(overrides: Partial<BankWithdrawDependencies> = {}) {
  const dependencies: BankWithdrawDependencies = {
    verifyUser: verifyBankUser,
    createBankReceive: createNgPosBankReceive,
    listHistory: listNgPosHistoryForOwner,
    ownsMerchant: ownsNgPosMerchant,
    listRecipients: listPocketBankRecipients,
    invokeLegacy: invokeNgPos,
    claimAction: claimCirclePocketAction,
    listActions: listCirclePocketActions,
    recordAction: recordCirclePocketAction,
    executions: paymentExecutionRepository,
    authorizeBankAccount: verifyBankPayoutBeneficiary,
    readBridgeStatus: readCircleBridgeStatus,
    reserveAllowance: reservePocketBankAllowance,
    now: Date.now,
    ...overrides,
  }
  return async function pocketBankWithdrawHandler(req: Request, res: Response) {
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed.' })
    const started = performance.now()
    let previous = started
    const timings: Record<string, number> = {}
    const mark = (stage: string) => {
      const now = performance.now()
      timings[stage] = Math.round(now - previous)
      previous = now
    }
    try {
      const identity = await dependencies.verifyUser(req)
      mark('auth')
      const action = text(req.body?.action, 30)
      if(action==='cashAvailable'||action==='cashReview'||action==='cashConfirm'||action==='cashStatus'){
        const pilot=await import('./gateway-bank-pilot.mjs')
        if(action==='cashAvailable')return res.json({ok:true,data:await pilot.bankCashAvailability(identity.userId)})
        try{return res.json({ok:true,data:await pilot.directAction(identity.userId,req.body)})}
        catch(e){
          const low=e instanceof Error&&e.message==='cash-insufficient'
          return res.status(409).json({ok:false,code:low?'cash-insufficient':'review',error:'Could not verify this Pocket Cash transfer.'})
        }
      }
      if (action === 'recipients' || action === 'favouriteRecipient') {
        res.setHeader('Cache-Control', 'no-store')
        const readPreferences = async () => {
          const begin=performance.now()
          try { return await dependencies.listActions(identity.userId, 500, 'bank-recipient.preference') }
          finally { timings.preferences=Math.round(performance.now()-begin) }
        }
        // Mutations must read preferences only after their write commits.
        const [recipients, existing] = await Promise.all([
          dependencies.listRecipients(identity.userId, timings),
          action === 'recipients' ? readPreferences() : undefined,
        ])
        mark('directory')
        if (action === 'favouriteRecipient') {
          const recipient = recipients.find(item => item.id === text(req.body?.recipientId))
          if (!recipient) return res.status(404).json({ ok: false, error: 'Recipient not found.' })
          if (typeof req.body?.favourite !== 'boolean') return res.status(400).json({ ok: false, error: 'Choose whether to save this recipient.' })
          const fingerprint = beneficiaryFingerprint(recipient.bankCode, recipient.accountNumber)
          await dependencies.recordAction({ ownerId: identity.userId, idempotencyKey: 'bank-favourite:' + fingerprint, action: 'bank-recipient.preference', status: 'completed', resourceId: fingerprint, metadata: { favourite: String(req.body.favourite) } })
        }
        const preferences = existing ?? await readPreferences()
        const favourites = new Set(preferences.filter(item => item.metadata?.favourite === 'true').map(item => item.resourceId))
        return res.json({ ok: true, data: recipients.map(item => ({ ...item, favourite: favourites.has(beneficiaryFingerprint(item.bankCode, item.accountNumber)) })) })
      }
      if (action === 'recover') {
        const unresolved = await dependencies.executions.listOwned(
          identity.userId,
          ['bank_payout'],
          ['prepared', 'authorized', 'submitted', 'processing', 'needs_review'],
        )
        const recovered = []
        for (const intent of unresolved.filter(item => item.resourceId).slice(0, 10)) {
          if(intent.metadata?.funding==='gateway-direct')continue
          const current = await dependencies.invokeLegacy(req, { action: 'offrampStatus', intent_id: intent.resourceId, refresh: true })
          if (current.status !== 200 || !current.body?.order) continue
          const execution = await syncExecution(identity.userId, current.body.order, dependencies)
          const route = routeRecord(await syncOwnedRoute(identity, text(current.body.order.intent_id), dependencies))
          recovered.push(publicOrder(current.body.order, execution, route))
        }
        return res.json({ ok: true, data: recovered })
      }
      if (action === 'prepare') {
        const idempotencyKey = text(req.headers['idempotency-key'], 128)
        if (!isPocketIdempotencyKey(idempotencyKey)) return res.status(400).json({ ok: false, error: 'A valid idempotency key is required.' })
        const pilot=req.body?.funding==='gateway-direct'?await import('./gateway-bank-pilot.mjs'):null
        if(pilot&&(!(await pilot.bankCashAvailable(identity.userId))||req.body?.source_asset!=='USDC'||!validPayoutCountry(req.body?.country)))return res.status(403).json({ok:false,error:'Pocket Cash is unavailable for this transfer.'})
        const withReview=async(order:ReturnType<typeof publicOrder>)=>{
          if(!pilot||!req.body?.review_source)return order
          const result=await pilot.includeBankReview(identity.userId,order,req.body.review_source)
          mark('cashReview')
          return result
        }
        const asset = baseStablecoin(req.body?.source_asset)
        if (asset === 'USDT' && !usdtPayoutAllowed({wallet:req.body?.wallet_address,account:req.body?.account_number,bankCode:req.body?.bank_code,amount:req.body?.amount_ngn})) return res.status(503).json({ok:false,error:'USDT bank payouts are not available yet.'})
        const amount = text(req.body?.amount_ngn, 30)
        const walletAddress = text(req.body?.wallet_address, 80)
        if (req.body?.country !== undefined && !['NG','UG','KE','TZ'].includes(req.body.country)) return res.status(400).json({ok:false,error:'Unsupported payout country.'})
        const country = req.body?.country === 'TZ' ? 'TZ' : req.body?.country === 'KE' ? 'KE' : req.body?.country === 'UG' ? 'UG' : 'NG'
        if (asset === 'USDT' && country !== 'NG') return res.status(400).json({ok:false,error:'USDT bank payouts currently support Nigeria only.'})
        const currency = pocketFiatCurrency(country)
        if ((pilot || req.body?.currency) && req.body.currency !== currency) return res.status(400).json({ok:false,error:'Payout currency does not match country.'})
        if (pilot && currency==='UGX' && !/^\d+(?:\.0{1,2})?$/.test(amount))return res.status(400).json({ok:false,error:'Enter a whole amount in Uganda shillings.'})
        const accountNumber = normalizePayoutAccount(req.body?.account_number, currency, req.body?.bank_code)
        if (!/^\d+(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) return res.status(400).json({ ok: false, error: 'Enter a valid payout amount.' })
        if (!/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) return res.status(400).json({ ok: false, error: 'Open your Base Circle wallet before withdrawing.' })
        if (!accountNumber || !text(req.body?.account_name) || !text(req.body?.bank_code)) return res.status(400).json({ ok: false, error: 'Enter a valid destination bank account.' })
        const review: BankReviewContext = { gatewayDirect:Boolean(pilot), identity: { userId: identity.userId, email: identity.email ?? '' }, mark }
        // Only public pricing overlaps beneficiary checks. Never prepare an order speculatively.
        if(pilot){
          review.quote=readBankQuote(currency,asset).catch(()=>null)
          const rates:import('./spending-limits.js').BankReviewRates=new Map()
          review.rates=rates
          void review.quote.then(async quote=>{
            if(!quote || asset!=='USDC' || Number(amount)<quote.bankMinimumFiat)return
            const units=Math.round(Number((Number(amount)/quote.rate).toFixed(6))*1e6)
            if(!Number.isSafeInteger(units)||units<=0)return
            const {readPocketBankPayoutLimit}=await import('./spending-limits.js')
            await readPocketBankPayoutLimit(currency,units,quote,rates,true)
          }).catch(()=>undefined)
        }
        const [beneficiary, replay] = await Promise.all([
          dependencies.authorizeBankAccount(req, {...req.body, currency, account_number: accountNumber}, undefined, review.identity),
          dependencies.executions.findByIdempotency(identity.userId, 'bank_payout', idempotencyKey)
        ])
        mark('beneficiaryAndReplay')
        if (replay) {
          const requestedBeneficiary = beneficiaryFingerprint(text(req.body?.bank_code, 20), accountNumber)
          const sameRequest = Boolean(pilot)===(replay.metadata.funding==='gateway-direct') && baseStablecoin(replay.metadata.asset) === asset && (replay.metadata.fiatCurrency || 'NGN') === currency && Number(replay.metadata.amountNgn) === Number(amount)
            && replay.metadata.bankCode === text(req.body?.bank_code, 20)
            && replay.metadata.bankName === text(req.body?.bank_name, 160)
            && replay.metadata.bankLast4 === accountNumber.slice(-4)
            && replay.metadata.accountName === text(req.body?.account_name, 200)
            && replay.metadata.memo === (text(req.body?.memo, 180) || 'Direct bank payout')
            && (!replay.metadata.beneficiaryFingerprint || replay.metadata.beneficiaryFingerprint === requestedBeneficiary)
          if (!sameRequest) {
            return res.status(409).json({ ok: false, error: 'This payment retry belongs to different payout details. Start a new payment.' })
          }
          if (!replay.resourceId) {
            return res.status(409).json({ ok: false, error: 'The earlier payout preparation is still being reconciled. Try again shortly.' })
          }
          const order = await assertOwnedOrder(req, identity, replay.resourceId, dependencies)
          if(pilot)return res.json({ok:true,data:await withReview(publicOrder(order,replay))})
          const execution = await syncExecution(identity.userId, order, dependencies)
          const route = routeRecord(await syncOwnedRoute(identity, replay.resourceId, dependencies))
          return res.json({ ok: true, data: publicOrder(order, execution, route) })
        }

        const fresh = beneficiary.verification
        const nameKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase()
        if ((fresh.bank_code && fresh.bank_code !== text(req.body.bank_code, 90)) ||
            (!fresh.name_required && nameKey(fresh.account_name) !== nameKey(req.body.account_name))) {
          return res.status(409).json({ ok: false, code: 'recipient-changed', error: 'Recipient changed. Verify again.' })
        }
        const forwardedRequest = {
          ...req,
          headers: req.headers,
          body: {
            ...req.body,
            amount,
            country,
            currency,
            account_number: accountNumber,
            flexible_amount: false,
            direct_payout: true,
            display_name: text(req.body?.memo) || 'Direct bank payout',
            client_origin: text(req.body?.client_origin),
          },
        } as Request
        const created = await dependencies.createBankReceive(forwardedRequest, forwardedRequest.body, review)
        mark('intent')
        const link = (created as any)?.link
        if (!link?.intent_id || !link?.merchant_id) throw Object.assign(new Error('Could not prepare the bank payout intent.'), { status: 502 })
        const prepared = await dependencies.invokeLegacy(req, {
          action: 'createOfframpOrder',
          intent_id: link.intent_id,
          refund_address: walletAddress,
          payer_wallet: walletAddress,
          payer_email: identity.email || text(req.body?.owner_email),
          payer_name: `${text(req.body?.owner_first_name)} ${text(req.body?.owner_last_name)}`.trim(),
          ensure_payable: true,
        }, review)
        mark('orderFinalize')
        if (prepared.status !== 200 || !prepared.body?.order) throw Object.assign(new Error(prepared.body?.error || 'Could not prepare bank payout.'), { status: prepared.status,code:prepared.body?.code,remainingNgn:prepared.body?.remainingNgn,dailyLimitNgn:prepared.body?.dailyLimitNgn,remainingUsd:prepared.body?.remainingUsd,dailyLimitUsd:prepared.body?.dailyLimitUsd })
        if (baseStablecoin(prepared.body.order.source_token) !== asset) throw Object.assign(Error('The payout asset does not match this request.'), {status:502})
        const execution = await dependencies.executions.create({
          ownerId: identity.userId, idempotencyKey, kind: 'bank_payout', amount: text(prepared.body.order.amount_usdc),
          sourceNetwork: 'base', settlementNetwork: 'base', destinationType: 'verified_bank_account',
          metadata: {
            asset,
            ...(pilot?pilot.bankSnapshot(prepared.body.order):{}),
            bankCode: text(req.body?.bank_code, 20),
            bankName: text(req.body?.bank_name, 160),
            bankLast4: accountNumber.slice(-4),
            beneficiaryFingerprint: beneficiaryFingerprint(text(req.body?.bank_code, 20), accountNumber),
            accountName: text(req.body?.account_name, 200),
            amountNgn: amount,
            fiatCurrency: currency,
            memo: text(req.body?.memo, 180) || 'Direct bank payout',
          },
        }, {resourceId:text(prepared.body.order.intent_id),providerReference:text(prepared.body.order.paycrest_order_id)})
        mark('executionCreate')
        const authorized = execution.intent.state === 'prepared'
          ? await dependencies.executions.update({ ownerId: identity.userId, intentId: execution.intent.id, state: 'authorized', resourceId: text(prepared.body.order.intent_id), providerReference: text(prepared.body.order.paycrest_order_id) })
          : execution.intent
        mark('executionAuthorize')
        return res.json({ ok: true, data: await withReview(publicOrder(prepared.body.order, authorized)) })
      }

      const id = text(req.body?.intent_id || req.body?.order_id)
      if (!id) return res.status(400).json({ ok: false, error: 'Missing bank payout id.' })
      const ownedOrder = await assertOwnedOrder(req, identity, id, dependencies)

      if((await executionForOrder(identity.userId,ownedOrder,dependencies))?.metadata?.funding==='gateway-direct')
        return res.status(409).json({ok:false,error:'Check your Pocket Cash payment in Activity.'})
      if (action === 'routeStatus') {
        return res.json({ ok: true, data: routeRecord(await syncOwnedRoute(identity, ownedOrder.intent_id, dependencies)) })
      }

      if (action === 'authorize') {
        const payable = await dependencies.invokeLegacy(req, {
          action: 'createOfframpOrder',
          intent_id: id,
          refund_address: text(req.body?.wallet_address),
          payer_wallet: text(req.body?.wallet_address),
          payer_email: identity.email,
          payer_name: text(req.body?.payer_name),
          ensure_payable: true,
        })
        if (payable.status !== 200 || !payable.body?.order) throw Object.assign(new Error(payable.body?.error || 'Could not open a current payout window.'), { status: payable.status,code:payable.body?.code,remainingNgn:payable.body?.remainingNgn,dailyLimitNgn:payable.body?.dailyLimitNgn,remainingUsd:payable.body?.remainingUsd,dailyLimitUsd:payable.body?.dailyLimitUsd })
        const validUntil = Date.parse(payable.body.order.valid_until || '')
        if (!Number.isFinite(validUntil) || validUntil <= dependencies.now() + 60_000) {
          throw Object.assign(new Error('The payout window is too close to expiry. Start the payment again.'), { status: 409 })
        }
        const execution = await syncExecution(identity.userId, payable.body.order, dependencies)
        if (execution?.state === 'expired') {
          return res.status(409).json({ ok: false, error: 'This payout window expired. Start a new payout.' })
        }
        const payoutOrder=payable.body.order
        await dependencies.reserveAllowance(identity.userId,{id:payoutOrder.intent_id,amount:payoutOrder.amount_ngn,currency:payoutOrder.fiat_currency||'NGN',usdc:payoutOrder.amount_usdc,token:baseStablecoin(payoutOrder.source_token),providerOrderId:payoutOrder.paycrest_order_id})
        const route = routeRecord(await syncOwnedRoute(identity, text(payable.body.order.intent_id), dependencies))
        return res.json({ ok: true, data: publicOrder(payable.body.order, execution, route) })
      }

      if (['routeStart','routeUpdate'].includes(action) && baseStablecoin(ownedOrder.source_token) !== 'USDC') return res.status(400).json({ok:false,error:'USDT payouts require USDT already on Base. USDC bridging is not available for this asset.'})
      if (action === 'routeStart') {
        const source = text(req.body?.source, 20)
        const destination = text(req.body?.destination, 20)
        const amount = text(req.body?.amount, 30)
        if ((source !== 'arbitrum' && source !== 'solana' && source !== 'arc' && source !== 'polygon') || destination !== 'base') {
          return res.status(400).json({ ok: false, error: 'Bank payout routing supports Arbitrum or Solana to Base.' })
        }
        const routeAmountUnits = usdcUnits(amount)
        const orderAmountUnits = usdcUnits(ownedOrder.amount_usdc)
        if (routeAmountUnits === null || routeAmountUnits <= 0n) {
          return res.status(400).json({ ok: false, error: 'Enter a valid bank payout routing amount.' })
        }
        if (orderAmountUnits === null || routeAmountUnits > orderAmountUnits) {
          return res.status(409).json({ ok: false, error: 'Bank payout routing amount exceeds the provider order.' })
        }
        const existing = await syncOwnedRoute(identity, ownedOrder.intent_id, dependencies)
        if (existing && existing.status !== 'failed' && existing.status !== 'completed') {
          return res.json({ ok: true, data: routeRecord(existing, false) })
        }
        if (existing?.status === 'failed' || existing?.status === 'completed') {
          const restarted = await dependencies.recordAction({
            ownerId: identity.userId,
            idempotencyKey: routeKey(ownedOrder.intent_id),
            action: 'bank-withdraw.route',
            status: 'started',
            resourceId: ownedOrder.intent_id,
            metadata: {
              intentId: ownedOrder.intent_id,
              source,
              destination: 'base',
              amount,
              txHash: '',
              paymentState: 'started',
              previousTxHash: existing.metadata?.txHash || '',
            },
          })
          return res.json({ ok: true, data: routeRecord(restarted, true) })
        }
        const claimed = await dependencies.claimAction({
          ownerId: identity.userId,
          idempotencyKey: routeKey(ownedOrder.intent_id),
          action: 'bank-withdraw.route',
          metadata: { intentId: ownedOrder.intent_id, source, destination: 'base', amount, txHash: '', paymentState: 'started' },
        })
        return res.json({ ok: true, data: routeRecord(claimed.record, claimed.claimed) })
      }

      if (action === 'routeUpdate') {
        const existing = await ownedRoute(identity, ownedOrder.intent_id, dependencies)
        if (!existing) return res.status(409).json({ ok: false, error: 'Bank payout routing has not started.' })
        const phase = text(req.body?.phase, 20)
        if (phase !== 'submitted' && phase !== 'completed' && phase !== 'failed') {
          return res.status(400).json({ ok: false, error: 'Invalid bank payout routing phase.' })
        }
        if (phase === existing.status) return res.json({ ok: true, data: routeRecord(existing) })
        const transitionAllowed = (existing.status === 'started' && (phase === 'submitted' || phase === 'failed'))
          || (existing.status === 'submitted' && phase === 'completed')
        if (!transitionAllowed) {
          return res.status(409).json({ ok: false, error: 'Bank payout routing cannot move backward or skip a confirmed phase.' })
        }
        const txHash = text(req.body?.tx_hash, 128) || existing.metadata?.txHash || ''
        if (phase !== 'failed' && !txHash) return res.status(400).json({ ok: false, error: 'Bank payout routing transaction is required.' })
        if (phase === 'completed') {
          const provider = await dependencies.readBridgeStatus(existing.metadata?.source as 'arbitrum' | 'solana' | 'arc' | 'ethereum' | 'polygon', txHash,undefined,{ownerId:identity.userId,destination:'base',amount:existing.metadata?.amount||''})
          if (!isCircleBridgeComplete(provider.status)) {
            return res.status(409).json({ ok: false, error: 'Circle has not confirmed this bank payout route yet.' })
          }
        }
        const updated = await dependencies.recordAction({
          ownerId: identity.userId,
          idempotencyKey: routeKey(ownedOrder.intent_id),
          action: 'bank-withdraw.route',
          status: phase,
          resourceId: txHash || ownedOrder.intent_id,
          metadata: { ...(existing.metadata ?? {}), txHash, paymentState: phase },
        })
        return res.json({ ok: true, data: routeRecord(updated) })
      }

      if (action === 'submit') {
        const txHash = text(req.body?.tx_hash, 128)
        if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
          return res.status(400).json({ ok: false, error: 'A valid payout transaction is required.' })
        }
        let execution = await executionForOrder(identity.userId, ownedOrder, dependencies)
        if (!execution) throw Object.assign(new Error('Bank payout execution was not found.'), { status: 404 })
        if (execution.transactionHash && execution.transactionHash.toLowerCase() !== txHash.toLowerCase()) {
          return res.status(409).json({ ok: false, error: 'This payout already has another submitted transaction.' })
        }
        if (execution.state === 'authorized') {
          execution = await dependencies.executions.update({
            ownerId: identity.userId,
            intentId: execution.id,
            state: 'submitted',
            expectedState: 'authorized',
            transactionHash: txHash,
          })
        } else if (!execution.transactionHash && (execution.state === 'submitted' || execution.state === 'processing' || execution.state === 'needs_review')) {
          execution = await dependencies.executions.update({
            ownerId: identity.userId,
            intentId: execution.id,
            transactionHash: txHash,
          })
        }
        // Persist first, then return verified handoff without a second HTTP round trip.
        const proof = await dependencies.invokeLegacy(req, {
          action:'markOfframpPaid',intent_id:id,tx_hash:txHash,
          payer_wallet:ownedOrder.payer_wallet,payer_email:identity.email,
        }).catch(()=>null)
        const current = proof?.status===200&&proof.body?.order?.tx_hash ? proof.body.order : ownedOrder
        if (current !== ownedOrder) execution = await syncExecution(identity.userId,current,dependencies)
        const route = routeRecord(await ownedRoute(identity, text(ownedOrder.intent_id), dependencies))
        return res.json({ ok: true, data: publicOrder(current, execution, route) })
      }

      if (action === 'confirm') {
        const existingExecution = await executionForOrder(identity.userId, ownedOrder, dependencies)
        if (existingExecution?.state === 'authorized') await dependencies.executions.update({ ownerId: identity.userId, intentId: existingExecution.id, state: 'submitted', transactionHash: text(req.body?.tx_hash) })
        const confirmed = await dependencies.invokeLegacy(req, {
          action: 'markOfframpPaid',
          intent_id: id,
          order_id: text(req.body?.order_id),
          tx_hash: text(req.body?.tx_hash),
          payer_wallet: text(req.body?.wallet_address),
          payer_email: identity.email,
        })
        if (confirmed.status !== 200 || !confirmed.body?.order) throw Object.assign(new Error(confirmed.body?.error || 'Could not verify bank payout transfer.'), { status: confirmed.status })
        const execution = await syncExecution(identity.userId, confirmed.body.order, dependencies)
        const route = routeRecord(await ownedRoute(identity, text(confirmed.body.order.intent_id), dependencies))
        return res.json({ ok: true, data: publicOrder(confirmed.body.order, execution, route) })
      }

      if (action === 'status') {
        const submitted = await executionForOrder(identity.userId, ownedOrder, dependencies)
        if (!ownedOrder.tx_hash && submitted?.transactionHash) {
          // Reuse the durable submitted hash rather than waiting for a broad
          // transfer scan or a provider webhook to discover the same payment.
          const proof = await dependencies.invokeLegacy(req, {
            action: 'markOfframpPaid', intent_id: id, tx_hash: submitted.transactionHash,
            payer_wallet: ownedOrder.payer_wallet, payer_email: identity.email,
          })
          if (proof.status === 200 && proof.body?.order?.tx_hash) {
            const execution = await syncExecution(identity.userId, proof.body.order, dependencies)
            const route = routeRecord(await ownedRoute(identity, id, dependencies))
            return res.json({ ok: true, data: publicOrder(proof.body.order, execution, route) })
          }
        }
        const status = await dependencies.invokeLegacy(req, { action: 'offrampStatus', intent_id: id, refresh: true })
        if (status.status !== 200 || !status.body?.order) throw Object.assign(new Error(status.body?.error || 'Could not refresh bank payout.'), { status: status.status })
        const execution = await syncExecution(identity.userId, status.body.order, dependencies)
        const route = routeRecord(await syncOwnedRoute(identity, text(status.body.order.intent_id), dependencies))
        return res.json({ ok: true, data: publicOrder(status.body.order, execution, route) })
      }

      return res.status(400).json({ ok: false, error: 'Unknown bank payout action.' })
    } catch (reason) {
      const error = reason as Error & { status?: number;code?:string;remainingNgn?:number;dailyLimitNgn?:number;remainingUsd?:number;dailyLimitUsd?:number }
      if (isDatabaseDisconnect(reason)) {
        const beforeReview = req.body?.action === 'prepare'
        return res.status(503).json({
          ok: false, code: 'BANK_SERVICE_INTERRUPTED',
          error: beforeReview
            ? 'We couldn’t load the transfer details. Wait a moment, then tap Continue again.'
            : 'We couldn’t confirm the transfer status. Check Activity before trying again.',
        })
      }
      const message = /no provider available|provider.*amount|conversion with amount/i.test(error.message || '')
        ? (req.body?.country === 'TZ' ? 'This amount is unavailable in Tanzania. Try a different amount.' : req.body?.country === 'KE' ? 'This Kenya shilling amount is unavailable right now. Try another amount.' : req.body?.country === 'UG' ? 'This Uganda shilling amount is unavailable right now. Try another amount.' : 'This Naira amount is unavailable right now. Try another amount.')
        : error.message || 'Bank payout failed.'
      return res.status(error.status ?? 500).json({ ok: false, error: message,...(error.code?.startsWith('KYC_')?{code:error.code,remainingNgn:error.remainingNgn,dailyLimitNgn:error.dailyLimitNgn,remainingUsd:error.remainingUsd,dailyLimitUsd:error.dailyLimitUsd}:{}) })
    } finally {
      if (req.body?.action === 'recipients' && dependencies.verifyUser === verifyBankUser) {
        console.info('[bank-recipients-ms]', JSON.stringify({ ...timings, status:res.statusCode, total: Math.round(performance.now() - started) }))
      }
      if (req.body?.action === 'prepare') {
        console.info('[bank-review-ms]', JSON.stringify({ ...timings, total: Math.round(performance.now() - started) }))
      }
    }
  }
}

const pocketBankWithdrawHandler = createPocketBankWithdrawHandler()
export default pocketBankWithdrawHandler
