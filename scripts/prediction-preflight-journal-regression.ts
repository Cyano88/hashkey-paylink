import {Keypair,PublicKey,TransactionInstruction,TransactionMessage,VersionedTransaction} from '@solana/web3.js'
import bs58 from 'bs58'
import assert from 'node:assert/strict'
import {mkdtemp} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {WorldOrderQuote} from '../api/pocket/world-prediction-quote.js'
for (const key of ['DATABASE_URL','POSTGRES_URL','RENDER','RENDER_SERVICE_ID','RENDER_EXTERNAL_URL']) delete process.env[key]
process.env.CIRCLE_POCKET_ACTION_STORE = join(await mkdtemp(join(tmpdir(),'prediction-preflight-')),'test.json')
process.env.POCKET_WORLD_QUOTE_SECRET='unit-test-only-'.repeat(4)
const {sealWorldOrder,WORLD_QUOTE_TTL_MS}=await import('../api/pocket/world-prediction-quote.js')
const {recordCirclePocketAction:save,findCirclePocketAction:find} = await import('../api/circle-pocket-action-journal.js')
const {broadcastWorldOrder:broadcast} = await import('../api/pocket/world-prediction-reconciliation.js')
const base = {ownerId:'test',action:'wallet.world-order',status:'submitted' as const}
for (const mode of ['slippage','simulation','accepted','network','unrecognized','cancel','legacy','competing']) {
  const idempotencyKey='test-'+mode
  const metadata={challengeId:'test',network:'solana',amount:'1000000',quoteToken:'fixture'}
  const row=await save({...base,idempotencyKey,metadata})
  const input={...row,metadata:{...metadata,txHash:'hash',signedTransaction:'bytes',...(mode==='legacy'?{}:{broadcastClaim:'first'})}}
  const signed=await save(input)
  if(mode==='competing'){
    const other=await save({...input,metadata:{...input.metadata,broadcastClaim:'second'}})
    assert.equal(other.metadata?.broadcastClaim,'first')
    continue
  }
  if(mode==='cancel')await save({...signed,status:'cancelled'})
  else await broadcast(signed,'bytes','hash',{} as WorldOrderQuote,{submit:async()=>mode==='network'?{kind:'network_error',message:'timeout'}:mode==='accepted'?{kind:'accepted',signature:'hash'}:{kind:'rpc_error',code:mode==='unrecognized'?-32005:-32002,message:mode==='slippage'?'SlippageLimitExceeded':'simulation failed'}})
  const result=await find(base.ownerId,idempotencyKey,base.action)
  const rejected=mode==='slippage'||mode==='simulation'
  assert.equal(result?.status,rejected?'not_submitted':'submitted',mode)
  assert.equal(result?.metadata?.txHash,'hash')
  if(rejected){
    assert.equal(result?.metadata?.failureReason,mode==='slippage'?'price_moved_preflight':'preflight_failed')
    assert.equal((await save(input)).status,'not_submitted')
  }
  console.log('PASS',mode)
}
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'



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


// Exercise the HTTP handler with a real signed fixture and local action journal.
const {createWorldOrderHandler}=await import('../api/pocket/world-prediction-order.js')
const {record,quote}=makeFixture()
const {signedTransaction,txHash,landerOutcome,landerAttemptedAt,...unsigned}=record.metadata
await save({...record,metadata:unsigned})
let sends=0
const handler=createWorldOrderHandler({
  enabled:()=>true,
  identity:async()=>({userId:record.ownerId}) as never,
  readLink:async()=>({privyUserId:record.ownerId,chain:'solana',purpose:'payment',circleBlockchain:'SOL',
    circleWalletAddress:quote.walletAddress,circleWalletId:quote.walletId}) as never,
  rpc:()=>({getGenesisHash:async()=>MAINNET_GENESIS}) as never,
  broadcast:async(row,bytes,signature,q)=>broadcast(row,bytes,signature,q,{submit:async()=>{
    sends++
    return {kind:'rpc_error',code:-32002,message:'SlippageLimitExceeded'}
  }})
})
async function request(action:string){
  let body:any
  const response={setHeader(){},status(){return response},json(data:unknown){body=data}}
  await handler({method:'POST',body:{action,quoteToken:unsigned.quoteToken,signedTransaction}} as never,response as never)
  assert.equal(body.status,'not_submitted',JSON.stringify(body))
  assert.equal(body.failureReason,'price_moved_preflight')
}
await request('submit')
await request('status')
await request('submit')
assert.equal(sends,1)
console.log('PASS submit, status and replay give immediate rejection with one mocked broadcast')
