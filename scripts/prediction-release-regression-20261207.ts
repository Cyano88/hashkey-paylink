import assert from 'node:assert/strict'
import {readFileSync, writeFileSync, mkdirSync, existsSync} from 'node:fs'
import {build} from 'esbuild'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {dirname, resolve} from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')
const activityPath = resolve(repoRoot, 'api/pocket/activity.ts')
const tempDir = resolve(repoRoot, '.codex-temp')
if (!existsSync(tempDir)) mkdirSync(tempDir, {recursive: true})

const original = readFileSync(activityPath, 'utf8')
const shimmedPath = resolve(tempDir, 'activity-under-test.ts')
writeFileSync(shimmedPath, original + '\nexport {bridgeActivityRow as __testBridgeActivityRow}\n')

const mocks: Record<string, string> = {
  './marketplace-activity.js': 'export const readPocketMarketplaceActivity=async()=>[]',
  '../../src/lib/merchantPaymentFees.js': 'export const merchantFeeTotal=()=>"0"',
  './cross-bridge-activity.js': 'export const readCrossBridgeActivity=async()=>[]',
  './checkout-activity.js': 'export const readPocketCheckoutActivity=async()=>[]',
  './bsc-wallet-activity.js': 'export const readBscWalletActivity=async()=>[]',
  '../../src/pocket/lib/pocketBscActivity.js': 'export const bscSwapActivity=()=>undefined',
  './native-wallet-activity.js': 'export const nativeHistoryNetworks=[];export const readPocketNativeHistory=async()=>[]',
  '../../src/pocket/lib/pocketCashConversion.js': 'export const cashConversionActivity=()=>undefined',
  './xstocks-notifications-store.js': 'export const readPocketEarnNoticeActivity=async()=>[]',
  './gifts/receipts.js': 'export const giftActivityRow=()=>undefined',
  '../../src/pocket/lib/pocketAssetMoveActivity.js': 'export const collapsePocketAssetMoves=(x)=>x',
  '../../src/pocket/lib/pocketPaymentFunding.js': 'export const groupPocketPaymentFunding=(x)=>x',
  '../../src/pocket/lib/pocketActivitySnapshot.js': 'export const mergePocketActivityRows=(a,b)=>[...a,...b]',
  './esim-checkout.js': 'export const readPocketEsimActivity=async()=>[]',
  './xpay-bank-store.js': 'export const readXPayConversionHashes=async()=>[]',
  '../../src/pocket/lib/pocketPurchaseKind.js': 'export const isIncomingPosPayment=()=>false;export const personalPocketActivity=(x)=>x',
  './activity-feed.js': 'export const createDurablePocketActivityHandler=()=>()=>{}',
  '../ng-pos.js': 'export const listNgPosHistoryForOwner=async()=>[];export const listNgPosResourcesForOwner=async()=>[]',
  '../privy-circle-link.js': 'export const verifiedPrivyUser=async()=>({userId:"u"})',
  '../../src/pocket/lib/pocketSchemas.js': 'export const isPocketActivityRow=()=>true',
  './wallet-chain-activity.js': 'export const readPocketPurchaseWalletAddresses=async()=>[];export const readPocketWalletChainActivity=async()=>[]',
  './bills-store.js': 'export const createPocketBillsStore=()=>({});export class PocketBillsStoreError extends Error{}',
  '../vtpass-config.js': 'export const readVtpassPhase0Config=()=>({})',
  '../event-registry.js': 'export const listRegisteredPaymentsForEventIds=async()=>[];export const listRegisteredPosPurchases=async()=>[];export const paymentReceiptId=()=>""',
  './paylink-store.js': 'export const pocketPaylinkRepository={}',
  './payment-execution-intents.js': 'export const paymentExecutionRepository={}',
  '../circle-pocket-action-journal.js': 'export const listCirclePocketActions=async()=>[]',
}

const bundleOut = resolve(tempDir, 'prediction-release-regression-20261207.mjs')
await build({
  entryPoints: [shimmedPath],
  outfile: bundleOut,
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  plugins: [{
    name: 'fixtures',
    setup(b) {
      b.onResolve({filter: /.*/}, args => mocks[args.path] ? {path: args.path, namespace: 'fixture'} : undefined)
      b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: mocks[args.path], loader: 'js'}))
    },
  }],
})

const mod = await import(pathToFileURL(bundleOut).href)
const bridgeActivityRow: (r: any) => any = mod.__testBridgeActivityRow

function buyRecord(overrides: Record<string, string | undefined> = {}, status = 'completed') {
  const metadata: Record<string, string> = {
    network: 'solana',
    walletAddress: 'Wallet111111111111111111111111111111111111',
    ticker: 'WXBTC-15M-ABC',
    series: '15M',
    side: 'up',
    direction: 'buy',
    amount: '1000000',
    assetSymbol: 'USDC',
    inputMint: 'usdc',
    outputMint: 'YES',
    txHash: 'sig1',
    outcomeUnits: '2000000',
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete metadata[k]
    else metadata[k] = v
  }
  return {
    id: 'r1', ownerId: 'u', idempotencyKey: 'pocket:world-order:q1', action: 'wallet.world-order',
    status, metadata, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_001_000,
  }
}

const results: string[] = []

// Case 1: Full-fill buy â€” filledInputUnits === inputUnits, no partialFill marker
{
  const record = buyRecord({filledInputUnits: '1000000'})
  const row = bridgeActivityRow(record)
  assert.ok(row, 'full-fill row must be produced')
  assert.equal(row.amount, '1', `full-fill amount should be requested 1 USDC, got ${row.amount}`)
  assert.equal(row.requestedAmount, undefined, 'full-fill must NOT carry requestedAmount')
  assert.equal(row.failureReason, undefined, 'full-fill must NOT carry failureReason')
  assert.equal(row.activityLabel, 'Prediction placed')
  results.push('PASS full-fill buy: amount=1, no requestedAmount, no failureReason')
}

// Case 2: Partial-fill buy â€” partialFill true and filledInputUnits < amount
{
  const record = buyRecord({filledInputUnits: '400000', partialFill: 'true', amountOut: '800000'})
  const row = bridgeActivityRow(record)
  assert.ok(row, 'partial-fill row must be produced')
  assert.equal(row.amount, '0.4', `partial-fill amount should reflect actual spent 0.4 USDC, got ${row.amount}`)
  assert.equal(row.requestedAmount, '1', `partial-fill requestedAmount should be 1 USDC, got ${row.requestedAmount}`)
  assert.equal(row.receivedAmount, '0.8', 'partial fill must use reconciled output, not original quoted outcome')
  results.push('PASS partial-fill buy: amount=0.4 (actual spent), requestedAmount=1 (original)')
}

// Case 2b: partialFill marker without filledInputUnits should fall back to requested amount
{
  const record = buyRecord({partialFill: 'true'})
  const row = bridgeActivityRow(record)
  assert.ok(row)
  assert.equal(row.amount, '1', 'missing filledInputUnits must not mis-shrink amount')
  assert.equal(row.requestedAmount, undefined, 'without filledInputUnits there is no requestedAmount')
  results.push('PASS partial-fill guard: missing filledInputUnits falls back safely')
}

// Case 3: Failed order carries failureReason through to row for each supported reason
for (const reason of ['price_moved', 'transaction_failed', 'order_expired'] as const) {
  const record = buyRecord({failureReason: reason}, 'failed')
  const row = bridgeActivityRow(record)
  assert.ok(row, `failed/${reason} row must be produced`)
  assert.equal(row.failureReason, reason, `row must expose failureReason=${reason}`)
  assert.equal(row.paycrestStatus, 'failed', `failed row paycrestStatus should be failed, got ${row.paycrestStatus}`)
  results.push(`PASS failed order: failureReason=${reason} propagates to receipt input`)
}

// Case 4: Sell path remains driven by m.filledInputUnits || m.amount; no requestedAmount injected
{
  const record = buyRecord({direction: 'sell', filledInputUnits: '500000', amountOut: '750000'})
  const row = bridgeActivityRow(record)
  assert.ok(row)
  assert.equal(row.amount, '0.5', 'sell amount uses filledInputUnits when present')
  assert.equal(row.requestedAmount, undefined, 'sell rows do not surface requestedAmount')
  results.push('PASS sell path unaffected: amount from filledInputUnits, no requestedAmount')
}

for (const line of results) console.log(line)
console.log(`PASS prediction-release-regression-20261207: ${results.length} assertions`)
