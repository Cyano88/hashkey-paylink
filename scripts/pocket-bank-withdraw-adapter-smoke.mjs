import assert from 'node:assert/strict'
import { createPocketBankWithdrawHandler, payoutState } from '../api/pocket/bank-withdraw.ts'
import { verifyBankPayoutBeneficiary } from '../api/pocket/verified-bank-name.ts'
import { createPaymentExecutionRepository } from '../api/pocket/payment-execution-intents.ts'
import { authorizePocketBankWithdraw, confirmPocketBankWithdraw, preparePocketBankWithdraw, readPocketBankWithdrawRoute, readPocketBankWithdrawStatus, recoverPocketBankWithdrawals, registerPocketBankWithdrawTransfer, startPocketBankWithdrawRoute, updatePocketBankWithdrawRoute } from '../src/pocket/api/pocketBankWithdrawClient.ts'
import { clearActivePocketBankPayout, readActivePocketBankPayout, readActivePocketBankPayoutAcceptance, readActivePocketBankPayoutTransfer, saveActivePocketBankPayout, saveActivePocketBankPayoutAcceptance } from '../src/pocket/lib/pocketBankPayoutState.ts'

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

async function request(handler, body, headers = {}) {
  const response = responseRecorder()
  await handler({ method: 'POST', body, headers }, response)
  return response
}

const thirdPartyBeneficiary = await verifyBankPayoutBeneficiary({}, {
  bank_code: '001',
  account_number: '0123456789',
}, {
  verifyUser: async () => ({ userId: 'privy-user-1', email: 'ada@example.com' }),
  profiles: { get: async () => ({ nameStatus: 'kyc_verified', resolvedName: 'ADA LOVELACE' }) },
  verifyAccount: async () => ({ bank_code: '001', account_name: 'GRACE HOPPER' }),
})
assert.equal(thirdPartyBeneficiary.verification.account_name, 'GRACE HOPPER')

let executionStore
const executions = createPaymentExecutionRepository({
  durable: true,
  isRender: false,
  readDurable: async () => executionStore,
  mutateDurable: async (_key, mutate) => {
    executionStore = await mutate(executionStore)
    return executionStore
  },
  createId: () => 'pex_bank_withdraw_test',
})

const processingOrder = {
  intent_id: 'intent_direct_001',
  paycrest_order_id: 'order_direct_001',
  merchant_id: 'merchant_direct_001',
  amount_ngn: '1600.00',
  amount_usdc: '1',
  receive_address: '0x1111111111111111111111111111111111111111',
  status: 'initiated',
  valid_until: new Date(Date.now() + 5 * 60_000).toISOString(),
  bank_name: 'Test Bank',
  bank_last4: '6789',
  bank_account_name: 'ADA LOVELACE',
}
const settledOrder = { ...processingOrder, status: 'settled', tx_hash: `0x${'2'.repeat(64)}` }
const calls = []
let routeAction
let bridgeState = 'pending'
let persistedOrder = processingOrder
let refreshedOrder = processingOrder
let historyReads = 0
let handlerNow = 2
let authCalls=0
const reviewUsers=[]
let allowanceBlocked=false;const allowances=[]
const handler = createPocketBankWithdrawHandler({
  executions,
  reserveAllowance: async (owner,input) => {if(allowanceBlocked)throw Object.assign(Error('Daily allowance reached.'),{status:403,code:'KYC_ADVANCED_REQUIRED',remainingNgn:0,dailyLimitNgn:50000});allowances.push({owner,input})},
  now: () => handlerNow,
  verifyUser: async () => {authCalls++;return {userId:'privy-user-1',email:'ada@example.com'}},
  authorizeBankAccount: async (_req,_body,_deps,identity) => {reviewUsers.push(identity?.userId);return { verification: { account_name: 'ADA LOVELACE' } }},
  readBridgeStatus: async () => {
    if (bridgeState === 'unavailable') throw new Error('Circle bridge status is temporarily unavailable.')
    return { status: bridgeState, destinationTxHash: bridgeState === 'confirmed' ? `0x${'4'.repeat(64)}` : undefined }
  },
  createBankReceive: async (req,_body,review) => {
    reviewUsers.push(review?.identity.userId)
    calls.push({ kind: 'create', body: req.body, headers: req.headers })
    return { ok: true, link: { intent_id: processingOrder.intent_id, merchant_id: processingOrder.merchant_id } }
  },
  ownsMerchant: async (owner, merchant) => owner === 'privy-user-1' && merchant === processingOrder.merchant_id,
  listHistory: async () => { historyReads++; return { merchants: [{ merchant_id: processingOrder.merchant_id }], orders: [], bankSendLinks: [], bankSendOrders: [] } },
  listActions: async () => routeAction ? [routeAction] : [],
  claimAction: async input => {
    routeAction = { id: 'route-1', ownerId: input.ownerId, idempotencyKey: input.idempotencyKey, action: input.action, status: 'started', metadata: input.metadata, createdAt: 1, updatedAt: 1 }
    return { record: routeAction, claimed: true }
  },
  recordAction: async input => {
    routeAction = { id: 'route-1', ownerId: input.ownerId, idempotencyKey: input.idempotencyKey, action: input.action, status: input.status, resourceId: input.resourceId, metadata: input.metadata, createdAt: 1, updatedAt: 2 }
    return routeAction
  },
  invokeLegacy: async (_req, body, review) => {
    if(review)reviewUsers.push(review.identity.userId)
    calls.push({ kind: 'legacy', body })
    if (body.action === 'offrampStatus') return { status: 200, body: { ok: true, order: body.refresh ? refreshedOrder : persistedOrder } }
    if (body.action === 'markOfframpPaid') { persistedOrder = { ...processingOrder, status: 'deposited', tx_hash: body.tx_hash }; return { status: 200, body: { ok: true, order: persistedOrder } } }
    return { status: 200, body: { ok: true, order: processingOrder } }
  },
})

const prepareBody = {
  action: 'prepare',
  owner_email: 'ada@example.com',
  owner_first_name: 'Ada',
  owner_last_name: 'Lovelace',
  bank_code: '001',
  bank_name: 'Test Bank',
  account_number: '0123456789',
  account_name: 'ADA LOVELACE',
  amount_ngn: '1600',
  wallet_address: '0x2222222222222222222222222222222222222222',
}
const idempotencyKey = 'pocket:bank-withdraw:test-request-0001'
const prepared = await request(handler, {...prepareBody,identity:{userId:'spoofed'}}, { authorization: 'Bearer privy-token', 'idempotency-key': idempotencyKey })
assert.equal(prepared.statusCode, 200)
assert.equal(authCalls,1)
assert.deepEqual(reviewUsers,Array(3).fill('privy-user-1'))
assert.equal(prepared.body.data.state, 'processing')
assert.equal(prepared.body.data.amountUsdc, '1')
assert.equal(prepared.body.data.executionId, 'pex_bank_withdraw_test')
assert.equal(prepared.body.data.executionState, 'authorized')
assert.equal(prepared.body.data.nextAction, 'ensure_liquidity')
assert.equal(calls[0].body.direct_payout, true)
assert.equal(calls[0].body.flexible_amount, false)
assert.equal(calls[0].headers.authorization, 'Bearer privy-token')
assert.equal(calls[1].body.action, 'createOfframpOrder')
assert.equal(calls[1].body.ensure_payable, true)
const replayedPrepare = await request(handler, prepareBody, { authorization: 'Bearer privy-token', 'idempotency-key': idempotencyKey })
assert.equal(replayedPrepare.statusCode, 200)
assert.equal(replayedPrepare.body.data.intentId, processingOrder.intent_id)
assert.equal(calls.filter(call => call.kind === 'create').length, 1, 'an idempotent retry must not create another provider payout')
const mismatchedReplay = await request(handler, { ...prepareBody, account_number: '9999996789' }, { authorization: 'Bearer privy-token', 'idempotency-key': idempotencyKey })
assert.equal(mismatchedReplay.statusCode, 409)
assert.match(mismatchedReplay.body.error, /different payout details/i)
assert.equal(calls.filter(call => call.kind === 'create').length, 1)

const unavailableHandler = createPocketBankWithdrawHandler({
  executions,
  verifyUser: async () => ({ userId: 'privy-user-1', email: 'ada@example.com' }),
  authorizeBankAccount: async () => ({verification:{bank_code:'001',account_name:'ADA LOVELACE'}}),
  createBankReceive: async () => {
    throw Object.assign(new Error('no provider available for USDC to NGN conversion with amount 1 on base'), { status: 503 })
  },
})
const changedRecipient = await request(unavailableHandler, {...prepareBody,account_name:'OLD NAME'}, {authorization:'Bearer privy-token','idempotency-key':'pocket:bank-withdraw:changed-recipient'})
assert.equal(changedRecipient.statusCode,409)
assert.equal(changedRecipient.body.code,'recipient-changed')
const unavailablePayout = await request(unavailableHandler, prepareBody, { authorization: 'Bearer privy-token', 'idempotency-key': 'pocket:bank-withdraw:test-request-0002' })
assert.equal(unavailablePayout.statusCode, 503)
assert.equal(unavailablePayout.body.error, 'This Naira amount is unavailable right now. Try another amount.')

const disconnected = createPocketBankWithdrawHandler({
  executions,
  verifyUser: async () => ({ userId: 'privy-user-1', email: 'ada@example.com' }),
  authorizeBankAccount: async () => ({verification:{bank_code:'001',account_name:'ADA LOVELACE'}}),
  createBankReceive: async () => { throw new Error('Connection terminated unexpectedly') },
})
const interrupted = await request(disconnected, prepareBody, { authorization: 'Bearer privy-token', 'idempotency-key': 'pocket:bank-withdraw:test-request-0003' })
assert.equal(interrupted.statusCode, 503)
assert.equal(interrupted.body.code, 'BANK_SERVICE_INTERRUPTED')
assert.match(interrupted.body.error, /Continue again/)
assert.doesNotMatch(interrupted.body.error, /terminated|postgres/i)

const authorized = await request(handler, {
  action: 'authorize',
  intent_id: processingOrder.intent_id,
  wallet_address: prepareBody.wallet_address,
  payer_name: 'Ada Lovelace',
})
assert.equal(authorized.statusCode, 200)
assert.equal(authorized.body.data.orderId, processingOrder.paycrest_order_id)
assert.equal(authorized.body.data.validUntil, processingOrder.valid_until)
assert.equal(calls.at(-1).body.action, 'createOfframpOrder')
assert.equal(calls.at(-1).body.ensure_payable, true)

assert.equal(allowances.length,1);assert.equal(allowances[0].input.amount,'1600.00');allowanceBlocked=true;const limitedAuthorization=await request(handler,{action:'authorize',intent_id:processingOrder.intent_id,wallet_address:prepareBody.wallet_address,payer_name:'Ada Lovelace'});assert.equal(limitedAuthorization.statusCode,403);assert.equal(limitedAuthorization.body.code,'KYC_ADVANCED_REQUIRED');assert.equal(limitedAuthorization.body.remainingNgn,0);allowanceBlocked=false;
const unsafeWindowHandler = createPocketBankWithdrawHandler({
  executions,
  verifyUser: async () => ({ userId: 'privy-user-1', email: 'ada@example.com' }),
  ownsMerchant: async (owner, merchant) => owner === 'privy-user-1' && merchant === processingOrder.merchant_id,
  listHistory: async () => ({ merchants: [{ merchant_id: processingOrder.merchant_id }], orders: [], bankSendLinks: [], bankSendOrders: [] }),
  invokeLegacy: async (_req, body) => ({ status: 200, body: { order: body.action === 'createOfframpOrder'
    ? { ...processingOrder, valid_until: new Date(Date.now() + 30_000).toISOString() }
    : processingOrder } }),
})
const unsafeWindow = await request(unsafeWindowHandler, {
  action: 'authorize',
  intent_id: processingOrder.intent_id,
  wallet_address: prepareBody.wallet_address,
  payer_name: 'Ada Lovelace',
})
assert.equal(unsafeWindow.statusCode, 409)
assert.match(unsafeWindow.body.error, /too close to expiry/i)

const historyBeforeRoute = historyReads
const routeMissing = await request(handler, { action: 'routeStatus', intent_id: processingOrder.intent_id })
assert.equal(routeMissing.body.data, null)
assert.equal(historyReads, historyBeforeRoute, 'Ownership must not refresh payment history')
const ethereumRoute = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'ethereum', destination: 'base', amount: '0.6' })
assert.equal(ethereumRoute.statusCode,400)
const routeZero = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'arbitrum', destination: 'base', amount: '0' })
assert.equal(routeZero.statusCode, 400)
const routeExcess = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'arbitrum', destination: 'base', amount: '1.000001' })
assert.equal(routeExcess.statusCode, 409)
const routeStarted = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'arbitrum', destination: 'base', amount: '0.6' })
assert.equal(routeStarted.body.data.phase, 'started')
assert.equal(routeStarted.body.data.claimed, true)
assert.equal(routeStarted.body.data.amount, '0.6')
const routeDuplicate = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'arbitrum', destination: 'base', amount: '0.6' })
assert.equal(routeDuplicate.body.data.claimed, false)
const routeSubmitted = await request(handler, { action: 'routeUpdate', intent_id: processingOrder.intent_id, phase: 'submitted', tx_hash: `0x${'3'.repeat(64)}` })
assert.equal(routeSubmitted.body.data.phase, 'submitted')
bridgeState = 'unavailable'
const recoverWhileCircleUnavailable = await request(handler, { action: 'recover' })
assert.equal(recoverWhileCircleUnavailable.statusCode, 200)
assert.equal(recoverWhileCircleUnavailable.body.data[0].nextAction, 'wait_bridge')
bridgeState = 'pending'
const recoverWhileMoving = await request(handler, { action: 'recover' })
assert.equal(recoverWhileMoving.body.data[0].nextAction, 'wait_bridge')
assert.equal(recoverWhileMoving.body.data[0].route.phase, 'submitted')
bridgeState = 'confirmed'
const recoverAfterArrival = await request(handler, { action: 'recover' })
assert.equal(recoverAfterArrival.body.data[0].nextAction, 'authorize_transfer')
assert.equal(recoverAfterArrival.body.data[0].route.phase, 'completed')
assert.equal(recoverAfterArrival.body.data[0].route.txHash, `0x${'3'.repeat(64)}`)
const routeCompleted = await request(handler, { action: 'routeUpdate', intent_id: processingOrder.intent_id, phase: 'completed', tx_hash: `0x${'3'.repeat(64)}` })
assert.equal(routeCompleted.body.data.phase, 'completed')
const routeBackward = await request(handler, { action: 'routeUpdate', intent_id: processingOrder.intent_id, phase: 'failed' })
assert.equal(routeBackward.statusCode, 409)
const routeRestarted = await request(handler, { action: 'routeStart', intent_id: processingOrder.intent_id, source: 'solana', destination: 'base', amount: '0.1' })
assert.equal(routeRestarted.body.data.phase, 'started')
assert.equal(routeRestarted.body.data.claimed, true)
assert.equal(routeRestarted.body.data.source, 'solana')
assert.equal(routeRestarted.body.data.amount, '0.1')
assert.equal(routeAction.metadata.previousTxHash, `0x${'3'.repeat(64)}`)

const submittedTransfer = await request(handler, {
  action: 'submit',
  intent_id: processingOrder.intent_id,
  tx_hash: `0x${'2'.repeat(64)}`,
})
assert.equal(submittedTransfer.statusCode, 200)
assert.equal(submittedTransfer.body.data.nextAction, 'provider_processing')
assert.equal(submittedTransfer.body.data.txHash, `0x${'2'.repeat(64)}`)
assert.equal(submittedTransfer.body.data.handoffVerified, true)
const duplicateSubmittedTransfer = await request(handler, {
  action: 'submit',
  intent_id: processingOrder.intent_id,
  tx_hash: `0x${'2'.repeat(64)}`,
})
assert.equal(duplicateSubmittedTransfer.statusCode, 200)
const conflictingSubmittedTransfer = await request(handler, {
  action: 'submit',
  intent_id: processingOrder.intent_id,
  tx_hash: `0x${'5'.repeat(64)}`,
})
assert.equal(conflictingSubmittedTransfer.statusCode, 409)

persistedOrder = processingOrder // Simulate a submission whose first proof was not yet available.
const callsBeforeRecovery = calls.length
const recoveredHandoff = await request(handler, { action: 'status', intent_id: processingOrder.intent_id })
assert.equal(recoveredHandoff.statusCode, 200)
assert.equal(recoveredHandoff.body.data.handoffVerified, true)
assert.equal(recoveredHandoff.body.data.state, 'processing', 'handoff is not bank delivery')
assert.ok(calls.slice(callsBeforeRecovery).some(call => call.body.action === 'markOfframpPaid'))
assert.equal(calls.slice(callsBeforeRecovery).some(call => call.body.action === 'offrampStatus' && call.body.refresh), false, 'verified handoff must not wait for provider refresh')

const confirmed = await request(handler, {
  action: 'confirm',
  intent_id: processingOrder.intent_id,
  order_id: processingOrder.paycrest_order_id,
  tx_hash: `0x${'2'.repeat(64)}`,
  wallet_address: prepareBody.wallet_address,
})
assert.equal(confirmed.statusCode, 200)
assert.equal(confirmed.body.data.state, 'processing')
assert.equal(confirmed.body.data.nextAction, 'provider_processing')
assert.equal(confirmed.body.data.txHash, `0x${'2'.repeat(64)}`)
assert.equal(confirmed.body.data.handoffVerified, true)
assert.equal(calls.at(-1).body.action, 'markOfframpPaid')

refreshedOrder = settledOrder
const status = await request(handler, { action: 'status', intent_id: processingOrder.intent_id })
assert.equal(status.statusCode, 200)
assert.equal(status.body.data.state, 'sent')
assert.equal(status.body.data.nextAction, 'done')
assert.equal(status.body.data.handoffVerified, true)
assert.equal(payoutState('validated'), 'processing')
assert.equal(payoutState('deposited'), 'processing')
assert.equal(payoutState('refunded'), 'refunded')
assert.equal(payoutState('failed'), 'failed')
assert.equal(payoutState('expired'), 'failed')
assert.equal(payoutState('cancelled'), 'failed')

let expiryExecutionStore
const expiryExecutions = createPaymentExecutionRepository({
  durable: true,
  isRender: false,
  readDurable: async () => expiryExecutionStore,
  mutateDurable: async (_key, mutate) => {
    expiryExecutionStore = await mutate(expiryExecutionStore)
    return expiryExecutionStore
  },
  createId: () => 'pex_bank_withdraw_expired',
})
const expiryNow = Date.parse('2026-08-16T09:00:00.000Z')
const expiredPendingOrder = { ...processingOrder, status: 'pending', valid_until: new Date(expiryNow - 1).toISOString(), tx_hash: '' }
const expiryHandler = createPocketBankWithdrawHandler({
  executions: expiryExecutions,
  reserveAllowance: async () => {},
  now: () => expiryNow,
  verifyUser: async () => ({ userId: 'privy-user-1', email: 'ada@example.com' }),
  authorizeBankAccount: async () => ({ verification: { account_name: 'ADA LOVELACE' } }),
  createBankReceive: async () => ({ ok: true, link: { intent_id: expiredPendingOrder.intent_id, merchant_id: expiredPendingOrder.merchant_id } }),
  ownsMerchant: async (owner, merchant) => owner === 'privy-user-1' && merchant === expiredPendingOrder.merchant_id,
  listHistory: async () => ({ merchants: [{ merchant_id: expiredPendingOrder.merchant_id }], orders: [], bankSendLinks: [], bankSendOrders: [] }),
  invokeLegacy: async (_req, body) => ({ status: 200, body: { ok: true, order: body.action === 'createOfframpOrder' ? processingOrder : expiredPendingOrder } }),
})
const expiryPrepared = await request(expiryHandler, prepareBody, { 'idempotency-key': 'pocket:bank-withdraw:expiry-test-0001' })
assert.equal(expiryPrepared.statusCode, 200)
const expiredStatus = await request(expiryHandler, { action: 'status', intent_id: expiredPendingOrder.intent_id })
assert.equal(expiredStatus.statusCode, 200)
assert.equal(expiredStatus.body.data.state, 'expired')
assert.equal(expiredStatus.body.data.executionState, 'expired')
assert.equal(expiredStatus.body.data.nextAction, 'done')
assert.equal(expiredStatus.body.data.txHash, '', 'an unused payout must never invent a transaction hash')
const expiredAuthorize = await request(expiryHandler, {
  action: 'authorize', intent_id: expiredPendingOrder.intent_id, wallet_address: prepareBody.wallet_address, payer_name: 'Ada Lovelace',
})
assert.equal(expiredAuthorize.statusCode, 409)
assert.match(expiredAuthorize.body.error, /start a new payout/i)

const forbidden = createPocketBankWithdrawHandler({
  executions,
  verifyUser: async () => ({ userId: 'other-user', email: 'other@example.com' }),
  ownsMerchant: async () => false,
  listHistory: async () => ({ merchants: [], orders: [], bankSendLinks: [], bankSendOrders: [] }),
  invokeLegacy: async () => ({ status: 200, body: { order: processingOrder } }),
})
const denied = await request(forbidden, { action: 'status', intent_id: processingOrder.intent_id })
assert.equal(denied.statusCode, 403)

const clientCalls = []
const fetcher = async (url, init) => {
  clientCalls.push({ url, init })
  const action = JSON.parse(init.body).action
  const data = action === 'recover'
    ? [prepared.body.data]
    : action.startsWith('route')
    ? { intentId: processingOrder.intent_id, phase: action === 'routeStart' ? 'started' : action === 'routeUpdate' ? JSON.parse(init.body).phase : 'completed', source: 'arbitrum', destination: 'base', amount: '1', txHash: `0x${'3'.repeat(64)}`, updatedAt: 2 }
    : prepared.body.data
  return { ok: true, json: async () => ({ ok: true, data }) }
}
await preparePocketBankWithdraw({ accessToken: 'privy-token', request: prepareBody, idempotencyKey, fetcher })
await authorizePocketBankWithdraw({ accessToken: 'privy-token', request: { intent_id: processingOrder.intent_id }, fetcher })
await confirmPocketBankWithdraw({ accessToken: 'privy-token', request: { intent_id: processingOrder.intent_id }, fetcher })
await registerPocketBankWithdrawTransfer({ accessToken: 'privy-token', request: { intent_id: processingOrder.intent_id, tx_hash: `0x${'2'.repeat(64)}` }, fetcher })
await readPocketBankWithdrawStatus({ accessToken: 'privy-token', intentId: processingOrder.intent_id, fetcher })
const recoveredClient = await recoverPocketBankWithdrawals({ accessToken: 'privy-token', fetcher })
assert.equal(recoveredClient[0].nextAction, 'ensure_liquidity')
await readPocketBankWithdrawRoute({ accessToken: 'privy-token', intentId: processingOrder.intent_id, fetcher })
await startPocketBankWithdrawRoute({ accessToken: 'privy-token', intentId: processingOrder.intent_id, source: 'arbitrum', amount: '1', fetcher })
await updatePocketBankWithdrawRoute({ accessToken: 'privy-token', intentId: processingOrder.intent_id, phase: 'submitted', txHash: `0x${'3'.repeat(64)}`, fetcher })
assert.equal(clientCalls[0].url, '/api/pocket/bank-withdraw')
assert.equal(clientCalls[0].init.headers.authorization, 'Bearer privy-token')
assert.equal(clientCalls[0].init.headers['idempotency-key'], idempotencyKey)
assert.equal(JSON.parse(clientCalls[0].init.body).action, 'prepare')
assert.equal(JSON.parse(clientCalls[1].init.body).action, 'authorize')
assert.equal(JSON.parse(clientCalls[2].init.body).action, 'confirm')
assert.equal(JSON.parse(clientCalls[3].init.body).action, 'submit')
assert.equal(JSON.parse(clientCalls[4].init.body).action, 'status')
assert.equal(JSON.parse(clientCalls[5].init.body).action, 'recover')
assert.equal(JSON.parse(clientCalls[6].init.body).action, 'routeStatus')
assert.equal(JSON.parse(clientCalls[7].init.body).action, 'routeStart')
assert.equal(JSON.parse(clientCalls[8].init.body).action, 'routeUpdate')
await assert.rejects(
  preparePocketBankWithdraw({ accessToken: 'privy-token', request: prepareBody, idempotencyKey, fetcher: async () => { throw new TypeError('Failed to fetch') } }),
  /could not reach the bank payout service/i,
)

const localValues = new Map()
globalThis.window = {
  localStorage: {
    getItem: key => localValues.get(key) ?? null,
    setItem: (key, value) => localValues.set(key, value),
    removeItem: key => localValues.delete(key),
  },
}
saveActivePocketBankPayout(processingOrder.intent_id)
assert.equal(readActivePocketBankPayout(), processingOrder.intent_id)
saveActivePocketBankPayout(processingOrder.intent_id, `0x${'2'.repeat(64)}`)
assert.equal(readActivePocketBankPayoutTransfer(processingOrder.intent_id), `0x${'2'.repeat(64)}`)
saveActivePocketBankPayout(processingOrder.intent_id)
assert.equal(readActivePocketBankPayoutTransfer(processingOrder.intent_id), `0x${'2'.repeat(64)}`, 'saving the active intent must preserve submitted transfer evidence')
saveActivePocketBankPayoutAcceptance(processingOrder.intent_id, { challengeId: 'challenge-1', transactionId: 'transaction-1' })
assert.deepEqual(readActivePocketBankPayoutAcceptance(processingOrder.intent_id), { challengeId: 'challenge-1', transactionId: 'transaction-1' })
saveActivePocketBankPayout(processingOrder.intent_id)
assert.deepEqual(readActivePocketBankPayoutAcceptance(processingOrder.intent_id), { challengeId: 'challenge-1', transactionId: 'transaction-1' }, 'saving a later payout state must preserve accepted Circle evidence')
clearActivePocketBankPayout(processingOrder.intent_id)
assert.equal(readActivePocketBankPayout(), '')

console.log('Circle Pocket direct bank-withdraw adapter smoke tests passed.')

const previousUsdtFlag = process.env.POCKET_USDT_PAYOUT_ENABLED
delete process.env.POCKET_USDT_PAYOUT_ENABLED
const disabledUsdt = await request(handler, {...prepareBody, source_asset:'USDT'}, {'idempotency-key':idempotencyKey})
assert.equal(disabledUsdt.statusCode, 503)
process.env.POCKET_USDT_PAYOUT_ENABLED = 'true'
const ugandaUsdt = await request(handler, {...prepareBody, source_asset:'USDT', country:'UG', currency:'UGX'}, {'idempotency-key':idempotencyKey})
assert.equal(ugandaUsdt.statusCode, 400)
assert.match(ugandaUsdt.body.error, /Nigeria only/)
const switchedAsset = await request(handler, {...prepareBody, source_asset:'USDT'}, {'idempotency-key':idempotencyKey})
assert.equal(switchedAsset.statusCode, 409, 'same idempotency key cannot switch assets')
await assert.rejects(preparePocketBankWithdraw({accessToken:'privy-token', request:{...prepareBody,source_asset:'USDT'},idempotencyKey,fetcher}), /asset does not match/)
persistedOrder = {...processingOrder,source_token:'USDT',source_network:'base'}
const usdtRoute = await request(handler, {action:'routeStart',intent_id:processingOrder.intent_id,source:'arbitrum',destination:'base',amount:'1'})
assert.equal(usdtRoute.statusCode, 400)
assert.match(usdtRoute.body.error, /USDT already on Base/)
if(previousUsdtFlag === undefined)delete process.env.POCKET_USDT_PAYOUT_ENABLED
else process.env.POCKET_USDT_PAYOUT_ENABLED = previousUsdtFlag
console.log('PASS: USDT rollout gate, retry asset binding, response asset binding and bridge exclusion.')
