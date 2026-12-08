import assert from 'node:assert/strict'
import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js'
import bs58 from 'bs58'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

for (const key of ['DATABASE_URL','POSTGRES_URL','RENDER','RENDER_SERVICE_ID','RENDER_EXTERNAL_URL']) delete process.env[key]
const journalDir = await mkdtemp(join(tmpdir(),'world-order-journal-'))
process.env.CIRCLE_POCKET_ACTION_STORE = join(journalDir,'actions.json')
process.env.POCKET_WORLD_QUOTE_SECRET = process.env.POCKET_WORLD_QUOTE_SECRET || 'a'.repeat(48)
process.env.POCKET_WORLD_ORDER_USERS = process.env.POCKET_WORLD_ORDER_USERS || 'owner-1'

const {reconcileWorldOrder} = await import('../api/pocket/world-prediction-reconciliation.js')
const {sealWorldOrder, WORLD_QUOTE_TTL_MS} = await import('../api/pocket/world-prediction-quote.js')
const {recordCirclePocketAction} = await import('../api/circle-pocket-action-journal.js')
const reconcileModule = await import('../api/pocket/reconciliation-worker.js')
const {runPocketReconciliation} = reconcileModule

const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'

type Captured = Record<string, unknown>

function makeFixture() {
  const wallet = Keypair.generate()
  const partner = Keypair.generate()
  const ix = new TransactionInstruction({
    programId: PublicKey.default,
    keys: [{pubkey: partner.publicKey, isSigner: true, isWritable: false}],
    data: Buffer.from([1]),
  })
  const message = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: [ix],
  }).compileToV0Message()
  const envelope = new VersionedTransaction(message)
  const reviewedRaw = Buffer.from(envelope.serialize()).toString('base64')
  envelope.sign([wallet])
  const signedRaw = Buffer.from(envelope.serialize()).toString('base64')
  const hash = bs58.encode(envelope.signatures[0])
  const quote = {
    id: 'quote-' + Math.random().toString(36).slice(2, 10),
    ownerId: 'owner-1',
    walletId: 'w-1',
    walletAddress: wallet.publicKey.toBase58(),
    ticker: 'WXBTC5M-26DEC072200-5',
    series: 'WXBTC5M',
    side: 'down' as const,
    direction: 'buy' as const,
    inputUnits: '1000000',
    outcomeUnits: '2000000',
    minimumOutcomeUnits: '1900000',
    inputMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    outputMint: 'BTCNoNoNoNoNoNoNoNoNoNoNoNoNoNoNoNoNoNoNoNo',
    outputUnits: '2000000',
    minimumOutputUnits: '1900000',
    executionMode: 'sync' as const,
    reviewedTransaction: reviewedRaw,
    blockhash: PublicKey.default.toBase58(),
    feeLamports: 5000,
    fundingLamports: 2039280,
    issuedAt: 1_000_000,
    expiresAt: 1_000_000 + WORLD_QUOTE_TTL_MS,
  }
  const quoteToken = sealWorldOrder(quote)
  const record = {
    id: 'rec-1',
    ownerId: 'owner-1',
    idempotencyKey: 'pocket:world-order:' + quote.id,
    action: 'wallet.world-order',
    status: 'submitted' as const,
    metadata: {
      network: 'solana',
      walletAddress: wallet.publicKey.toBase58(),
      quoteToken,
      ticker: quote.ticker,
      series: quote.series,
      side: quote.side,
      direction: quote.direction,
      amount: quote.inputUnits,
      assetSymbol: 'USDC',
      inputMint: quote.inputMint,
      outputMint: quote.outputMint,
      outputUnits: quote.outputUnits,
      minimumOutputUnits: quote.minimumOutputUnits,
      executionMode: quote.executionMode,
      challengeId: 'challenge-1',
      signedTransaction: signedRaw,
      txHash: hash,
      landerOutcome: 'accepted:' + hash,
      landerAttemptedAt: String(1_000_000),
      intentFingerprint: 'world:buy:w-1:' + quote.ticker + ':' + quote.side + ':' + quote.inputUnits,
    } as Record<string, string>,
    createdAt: 1_000_000,
    updatedAt: 1_000_000,
  }
  return {wallet, record, hash, quote}
}

function rpcFactory(behavior: {
  signatureStatus?: unknown
  blockhashValid?: boolean
  transaction?: unknown
  throwOnStatuses?: Error
  throwOnTransaction?: Error
}) {
  return () => ({
    getGenesisHash: async () => MAINNET_GENESIS,
    getSignatureStatuses: async () => {
      if (behavior.throwOnStatuses) throw behavior.throwOnStatuses
      return {value: [behavior.signatureStatus ?? null]}
    },
    isBlockhashValid: async () => ({value: Boolean(behavior.blockhashValid)}),
    getTransaction: async () => {
      if (behavior.throwOnTransaction) throw behavior.throwOnTransaction
      return behavior.transaction ?? null
    },
  }) as any
}

function recordCapture(writes: Captured[]) {
  return (async (input: any) => {
    writes.push({status: input.status, metadata: {...input.metadata}})
    return {...input, createdAt: input.createdAt ?? 0, updatedAt: Date.now()}
  }) as any
}

const results: string[] = []

// Case 1: Dropped transaction - signed, Lander accepted, getSignatureStatuses null, blockhash expired past grace -> not_submitted
{
  const {record} = makeFixture()
  const writes: Captured[] = []
  const now = 1_000_000 + 60_000 + 60_000 + 1 // past 60s indexer grace after lander attempt
  const result = await reconcileWorldOrder(record as any, {
    rpc: rpcFactory({signatureStatus: null, blockhashValid: false}),
    record: recordCapture(writes),
    now: () => now,
  } as any)
  assert.equal(result.status, 'not_submitted', `dropped+expired must reach not_submitted, got ${result.status}`)
  assert.equal(writes.length, 1, 'exactly one durable write expected on terminal transition')
  assert.equal(writes[0]!.status, 'not_submitted', 'persisted status must be not_submitted')
  assert.equal((writes[0]!.metadata as Record<string,string>).approvalOutcome, 'signature_not_found_after_blockhash_expiry', 'terminal transition must carry explicit chain-expiry evidence')
  results.push('PASS dropped+expired buy: reconcile returns not_submitted and persists it')
}

{
  const {record} = makeFixture()
  const submitted = await recordCirclePocketAction(record as any)
  const unproven = await recordCirclePocketAction({...record, status:'not_submitted'} as any)
  assert.equal(unproven.status, 'submitted', 'signed World order cannot be closed without expiry proof')
  const expired = await recordCirclePocketAction({...record, status:'not_submitted', metadata:{...record.metadata, approvalOutcome:'signature_not_found_after_blockhash_expiry'}} as any)
  assert.equal(expired.status, 'not_submitted', 'signed World order can close after explicit expiry proof')
  const replay = await recordCirclePocketAction({...expired, status:'submitted'} as any)
  assert.equal(replay.status, 'not_submitted', 'terminal not_submitted status cannot be revived by a replay')
  assert.equal(submitted.status, 'submitted')
  results.push('PASS World-order journal: requires expiry proof, allows canonical terminal transition, blocks replay revival')
}

// Case 2: RPC failure during reconcile - getSignatureStatuses throws -> record remains recoverable (no mutation, no terminal state)
{
  const {record} = makeFixture()
  const writes: Captured[] = []
  let threw = false
  try {
    await reconcileWorldOrder(record as any, {
      rpc: rpcFactory({throwOnStatuses: Error('rpc offline')}),
      record: recordCapture(writes),
      now: () => 1_000_000 + 60_000 + 60_000 + 1,
    } as any)
  } catch (error) {
    threw = true
    assert.match(String(error), /rpc offline/, 'RPC error should propagate, not be swallowed into corrupt status')
  }
  assert.equal(threw, true, 'RPC failure should surface, not silently finalize the record')
  assert.equal(writes.length, 0, 'RPC failure must not persist any mutation')
  results.push('PASS rpc_failure during reconcile: throws, no mutation, record remains recoverable')
}

// Case 3: Blockhash expired but inside 60s indexer grace -> pending, no mutation
{
  const {record, hash} = makeFixture()
  const writes: Captured[] = []
  const now = 1_000_000 + 30_000 // inside grace
  const result = await reconcileWorldOrder(record as any, {
    rpc: rpcFactory({signatureStatus: null, blockhashValid: false}),
    record: recordCapture(writes),
    now: () => now,
  } as any)
  assert.equal(result.status, 'pending', `inside grace must return pending, got ${result.status}`)
  assert.equal((result as {txHash?:string}).txHash, hash, 'pending response must still expose txHash')
  assert.equal(writes.length, 0, 'inside-grace pending must not persist any mutation')
  results.push('PASS inside-grace: reconcile returns pending with txHash, no mutation')
}

// Case 4: Happy path - confirmed with pre/post token balances -> completed
{
  const {wallet, record, hash, quote} = makeFixture()
  const walletAddr = wallet.publicKey.toBase58()
  const inputMint = quote.inputMint
  const outputMint = quote.outputMint
  const requested = BigInt(quote.inputUnits)
  const minOut = BigInt(quote.minimumOutputUnits)
  const received = minOut + 1n
  const writes: Captured[] = []
  const transaction = {
    meta: {
      preTokenBalances: [
        {mint: inputMint, owner: walletAddr, uiTokenAmount: {amount: requested.toString()}},
        {mint: outputMint, owner: walletAddr, uiTokenAmount: {amount: '0'}},
      ],
      postTokenBalances: [
        {mint: inputMint, owner: walletAddr, uiTokenAmount: {amount: '0'}},
        {mint: outputMint, owner: walletAddr, uiTokenAmount: {amount: received.toString()}},
      ],
    },
  }
  const result = await reconcileWorldOrder(record as any, {
    rpc: rpcFactory({
      signatureStatus: {confirmationStatus: 'confirmed', err: null},
      blockhashValid: true,
      transaction,
    }),
    record: recordCapture(writes),
    now: () => 1_000_000 + 5_000,
  } as any)
  assert.equal(result.status, 'completed', `happy path must reach completed, got ${result.status}`)
  assert.equal((result as {txHash?:string}).txHash, hash, 'completed response must carry txHash')
  assert.equal((result as {amountOut?:string}).amountOut, received.toString(), 'amountOut must equal post-pre output delta')
  assert.equal((result as {filledInputUnits?:string}).filledInputUnits, requested.toString(), 'filledInputUnits must equal pre-post input delta')
  assert.equal(writes.length, 1, 'completed must persist one write')
  assert.equal(writes[0]!.status, 'completed')
  results.push('PASS happy path: on-chain pre/post deltas reconcile to completed')
}

// Case 5: Worker coverage - runPocketReconciliation must actually invoke reconcileWorldOrder on submitted wallet.world-order records.
{
  const submittedRecord: any = {
    id: 'rec-worker-1',
    ownerId: 'owner-1',
    idempotencyKey: 'pocket:world-order:q-worker',
    action: 'wallet.world-order',
    status: 'submitted',
    metadata: {network: 'solana', walletAddress: 'Wallet111111111111111111111111111111111111', quoteToken: 'dummy'},
    createdAt: 0,
    updatedAt: 0,
  }
  const seen: string[] = []
  const fakeReconcileWorldOrder = async (r: any) => {
    seen.push(r.id)
    return {status: 'not_submitted'}
  }
  const noop = async () => undefined
  const deps: any = {
    reconcileBscInbound: async () => ({status: 'unchanged'}),
    reconcileBscOutbound: async () => ({checked: 0, errors: 0}),
    reconcileBsc: async () => ({checked: 0, billingChecked: false, unresolved: 0}),
    reconcileCash: async () => ({status: 'unchanged'}),
    reconcileWorldCashWithdrawal: async () => ({status: 'unchanged'}),
    reconcileSolanaSwap: async () => ({status: 'unchanged'}),
    reconcileNativeSwap: async () => ({status: 'unchanged'}),
    reconcileNative: async () => ({status: 'unchanged'}),
    reconcileWorldOrder: fakeReconcileWorldOrder,
    auditXLayerBilling: noop,
    executions: {listUnresolved: async () => []},
    reconcilePaycrest: async () => ({}),
    reconcileBill: async () => ({}),
    checkoutExpiryEvidence: async () => null,
    readStockCheckout: async () => null,
    readBscCheckout: async () => null,
    readCheckout: async () => null,
    syncCheckout: async () => ({}),
    expireCheckout: async () => ({}),
    readPolymarketFunding: async () => ({}),
    listBridges: async (action: string) => action === 'wallet.world-order' ? [submittedRecord] : [],
    reconcileUsdt: async () => ({status: 'unchanged'}),
    reconcileXLayerOutbound: async () => ({status: 'unchanged'}),
    reconcileXLayer: async () => ({status: 'unchanged'}),
    readBridge: async () => ({}),
    recordAction: async (input: any) => input,
    appendLedger: async () => undefined,
    sendEmail: async () => undefined,
    mutateDurable: async () => undefined,
    now: () => 1_000_000,
  }
  await runPocketReconciliation(deps)
  assert.ok(seen.includes('rec-worker-1'), 'runPocketReconciliation must invoke reconcileWorldOrder on submitted wallet.world-order records')
  results.push('PASS scheduled worker: runPocketReconciliation drives reconcileWorldOrder on submitted buy records')
}

for (const line of results) console.log(line)
console.log(`PASS prediction-pending-recovery-regression-20261207: ${results.length} assertions`)
await rm(journalDir,{recursive:true,force:true})
