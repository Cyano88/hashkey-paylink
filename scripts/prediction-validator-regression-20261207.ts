import assert from 'node:assert/strict'
import {isPocketActivityRow} from '../src/pocket/lib/pocketSchemas'

const base = {
  eventId: 'pocket-world-order:abc-123',
  txHash: '5xZ9kQ7m',
  chain: 'solana',
  payer: '11111111111111111111111111111111',
  memo: 'Bitcoin Up · 1h',
  assetSymbol: 'USDC',
  predictionTicker: 'WXBTC-UP-1H',
  predictionSide: 'up' as const,
  ts: 1_733_000_000_000,
  statusUpdatedAt: 1_733_000_000_000,
  source: 'prediction-order',
  contextLabel: 'Bitcoin Up · 1h',
  settlementType: 'prediction_order',
  paycrestStatus: 'completed',
  activityLabel: 'Prediction placed',
  direction: 'out' as const,
  destination: 'World',
}

const results: string[] = []

{
  const row = {...base, amount: '1'}
  assert.equal(isPocketActivityRow(row), true, 'full-fill row must pass real validator')
  results.push('PASS validator: full-fill row accepted (amount=1, no requestedAmount)')
}

{
  const row = {...base, amount: '0.4', requestedAmount: '1'}
  assert.equal(isPocketActivityRow(row), true, 'partial-fill row must pass real validator')
  results.push('PASS validator: partial-fill row accepted (amount=0.4, requestedAmount=1)')
}

{
  const row = {...base, amount: '1', paycrestStatus: 'failed', failureReason: 'price_moved'}
  assert.equal(isPocketActivityRow(row), true, 'failed+price_moved row must pass real validator')
  results.push('PASS validator: failed+price_moved row accepted (failureReason present)')
}

{
  const row = {...base, amount: '1', paycrestStatus: 'failed', failureReason: 'transaction_failed'}
  assert.equal(isPocketActivityRow(row), true, 'failed+transaction_failed row must pass real validator')
  results.push('PASS validator: failed+transaction_failed row accepted')
}

{
  const row = {...base, amount: '1', paycrestStatus: 'failed', failureReason: 'order_expired'}
  assert.equal(isPocketActivityRow(row), true, 'failed+order_expired row must pass real validator')
  results.push('PASS validator: failed+order_expired row accepted')
}

{
  const row = {...base, amount: '0.4', requestedAmount: 'not-a-number'}
  assert.equal(isPocketActivityRow(row), false, 'malformed requestedAmount must be rejected')
  results.push('PASS validator: malformed requestedAmount rejected')
}

{
  const row = {...base, amount: '0.4', requestedAmount: '1', failureReason: 'x'.repeat(81)}
  assert.equal(isPocketActivityRow(row), false, 'oversize failureReason must be rejected')
  results.push('PASS validator: oversize failureReason rejected')
}

for (const line of results) console.log(line)
console.log(`PASS prediction-validator-regression-20261207: ${results.length} assertions`)
