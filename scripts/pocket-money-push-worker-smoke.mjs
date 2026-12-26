import assert from 'node:assert/strict'
import { runPocketMoneyPushWorker as runWorker } from '../api/pocket/money-push-worker.ts'

const runPocketMoneyPushWorker = overrides => runWorker({stockFees:async()=>new Set(['0x'+'a'.repeat(64)]),readEventPushes:async()=>[],acknowledgeEventPushes:async()=>{},readDeferred:async()=>[],saveDeferred:async()=>{},...overrides})

const now = 2_000_000
const incomingHash = `0x${'1'.repeat(64)}`
const outgoingHash = `0x${'2'.repeat(64)}`
const internalHash = `0x${'3'.repeat(64)}`
const requestHash = `0x${'4'.repeat(64)}`
const tradeHash='0x'+'8'.repeat(64)
const bridgeHash = `0x${'5'.repeat(64)}`
const oldHash = `0x${'6'.repeat(64)}`
const acceptedHash = `0x${'7'.repeat(64)}`
const row = (overrides) => ({
  id: overrides.txHash,
  eventId: overrides.txHash,
  txHash: overrides.txHash,
  title: 'USDC moved',
  amount: '1',
  currency: 'USDC',
  assetSymbol: 'USDC',
  chain: 'base',
  ts: now - 31_000,
  source: overrides.direction === 'in' ? 'wallet-deposit' : 'wallet-withdrawal',
  paycrestStatus: 'confirmed',
  direction: overrides.direction,
  ...overrides,
})
const pushes = []
const paidRequests = []
const result = await runPocketMoneyPushWorker({
  configured: () => true,
  readContext: async()=>[],
  listOwners: async () => ['owner-1'],
  readActivity: async () => [
    row({txHash:'0x'+'a'.repeat(64),direction:'out',amount:'0.003567'}),
    row({ txHash: incomingHash, direction: 'in', payer: '0xexternal' }),
    row({ txHash: outgoingHash, direction: 'out', recipient: '0xrecipient' }),
    row({ txHash: internalHash, direction: 'out', recipient: '0xownwallet' }),
    row({ txHash: requestHash, direction: 'out', recipient: '0xrequester' }),
    row({txHash:tradeHash,direction:'out',amount:'0.997',recipient:'pool'}),
    row({txHash:tradeHash,eventId:'trade-fee',direction:'out',amount:'0.003',recipient:'treasury'}),
    row({ txHash: bridgeHash, direction: 'out', recipient: '0xbridge' }),
    row({ txHash: oldHash, direction: 'in', payer: '0xold', ts: now - 11 * 60_000 }),
    row({ txHash: acceptedHash, direction: 'out', recipient: '0xrequester', amount: '3' }),
  ],
  readWallets: async () => [{ network: 'base', walletAddress: '0xownwallet' }],
  listActions: async () => [{action:'wallet.base-stock',ownerId:'owner-1',status:'completed',metadata:{network:'base',txHash:tradeHash,settledAt:String(now-31000),symbol:'NVDAc',side:'buy',filledStockUnits:'714398'}},{ action: 'wallet.bridge', resourceId: bridgeHash, metadata: {}, ownerId: 'owner-1' }],
  listRequests: async () => [
    { id: 'paid-request', status: 'paid', transactionHash: requestHash },
    { id: 'accepted-request', status: 'accepted', recipientId: 'owner-1', senderId: 'requester-1', senderAddress: '0xrequester', amount: '3', updatedAt: now - 32_000 },
  ],
  markRequestPaid: async (ownerId, requestId, txHash) => {
    paidRequests.push({ ownerId, requestId, txHash })
    return { id: requestId, senderId: 'requester-1', recipientId: ownerId, amount: '3' }
  },
  sendPush: async (ownerId, eventId, input) => { pushes.push({ ownerId, eventId, input });return true },
  now: () => now,
})

assert.deepEqual(result, { ok: true, owners: 1, notifications: 5, errors: 0 })
assert.deepEqual(paidRequests, [{ ownerId: 'owner-1', requestId: 'accepted-request', txHash: acceptedHash }])
assert.equal(pushes.length, 5)
assert.deepEqual(pushes.map(item => item.input.title).sort(), ['Request paid', 'Request paid', 'Stock purchased', 'USDC received', 'USDC sent'])
assert.ok(pushes.every(item => item.input.path.startsWith('/activity')))
assert.ok(pushes.every(item => item.input.tag.startsWith('pocket-')))
assert.ok(pushes.some(item => item.eventId.includes(incomingHash)))
assert.ok(pushes.some(item => item.eventId.includes(outgoingHash)))
assert.equal(pushes.some(item => item.eventId.includes(acceptedHash)), false, 'accepted request transfer must not also produce a generic push')
const olderHash = `0x${'8'.repeat(64)}`
const olderPushes = []
const olderMarks = []
const olderResult = await runPocketMoneyPushWorker({
  configured: () => true,
  readContext: async()=>[],
  listOwners: async () => ['owner-old'],
  readActivity: async () => [],
  readWallets: async () => [{ network: 'base', walletAddress: '0xpayer' }],
  listActions: async () => [],
  listRequests: async () => [{ id: 'older-request', status: 'accepted', recipientId: 'owner-old', senderId: 'requester-old', senderAddress: '0x1111111111111111111111111111111111111111', amount: '2', network: 'base', updatedAt: now - 60 * 60_000 }],
  markRequestPaid: async (ownerId, requestId, txHash) => {
    olderMarks.push({ ownerId, requestId, txHash })
    return { id: requestId, senderId: 'requester-old', recipientId: ownerId, amount: '2' }
  },
  findEvm: async input => { assert.equal(input.exactAmount, true); assert.equal(input.lookbackBlocks, 43_200n); assert.equal(input.chunkSize, 3_600n); return { txHash: olderHash } },
  findSolana: async () => null,
  sendPush: async (ownerId, eventId, input) => { olderPushes.push({ ownerId, eventId, input }) },
  now: () => now,
})
assert.deepEqual(olderResult, { ok: true, owners: 1, notifications: 2, errors: 0 })
assert.deepEqual(olderMarks, [{ ownerId: 'owner-old', requestId: 'older-request', txHash: olderHash }])
assert.deepEqual(olderPushes.map(item => item.input.title).sort(), ['Request paid', 'Request paid'])
console.log('Pocket money push worker smoke tests passed: recent and older accepted payments reconcile to Paid while confirmed external sends and receipts notify without duplicates.')
const bankHash='0x'+'a'.repeat(64),billHash='0x'+'b'.repeat(64),refundHash='0x'+'c'.repeat(64),sourceHash='0x'+'d'.repeat(64),mintHash='0x'+'e'.repeat(64)
const scopedPushes=[]
const scoped=await runPocketMoneyPushWorker({configured:()=>true,listOwners:async()=>['scoped'],readWallets:async()=>[],listActions:async()=>[{action:'bank-withdraw.route',metadata:{txHash:sourceHash,destinationTxHash:mintHash}}],listRequests:async()=>[],readActivity:async()=>[
 row({txHash:bankHash,direction:'out',recipient:'bank'}),row({txHash:bankHash,eventId:'fee',direction:'out',recipient:'treasury',amount:'0.01'}),row({txHash:billHash,direction:'out',recipient:'bill'}),row({txHash:refundHash,direction:'in',payer:'bill'}),row({txHash:sourceHash,direction:'out',recipient:'bridge'}),row({txHash:mintHash,direction:'in',payer:'bridge'})],
 readContext:async()=>[
 {...row({txHash:bankHash,direction:'out'}),eventId:'bank-payment',source:'bank-withdraw',bankOrderId:'bank-order',accountName:'Fixture Name',bankName:'OPay',amountNgn:'1000',fiatCurrency:'NGN',bankSettlementStatus:'settled',ts:now-3600000,statusUpdatedAt:now-1000},
 {...row({txHash:billHash,direction:'out'}),eventId:'bill-payment',source:'bills',billCategory:'airtime',amountNgn:'200',paycrestStatus:'refunded',refundTxHash:refundHash},
 {...row({txHash:sourceHash,direction:'out'}),source:'wallet-bridge',fundingParent:'bank-withdraw:bank-order',paycrestStatus:'completed'}],
 sendPush:async(owner,eventId,input)=>{scopedPushes.push(input);return true},now:()=>now})
assert.equal(scoped.errors,0);assert.equal(scopedPushes.length,2)
assert.deepEqual(scopedPushes.map(n=>n.title).sort(),['Bank transfer successful','Refund completed'])
assert(scopedPushes.every(n=>n.path.includes('?receipt=')))
console.log('PASS scoped worker: delayed bank settlement notifies, bill refund notifies once, debit/fee/refund deposit/bridge legs remain silent')
const movePushes=[]
await runPocketMoneyPushWorker({configured:()=>true,listOwners:async()=>['moves'],readWallets:async()=>[],listActions:async()=>[],listRequests:async()=>[],readActivity:async()=>[row({txHash:sourceHash,direction:'out'}),row({txHash:mintHash,direction:'in'}),row({txHash:billHash,direction:'out'}),row({txHash:billHash,direction:'in'})],readContext:async()=>[
 {...row({txHash:sourceHash,direction:'out'}),source:'wallet-bridge',chain:'arc',destination:'base',destinationTxHash:mintHash,paycrestStatus:'completed'},
 {...row({txHash:billHash,direction:'out'}),source:'wallet-swap',chain:'arc',contextLabel:'1 USDC to 1 token',paycrestStatus:'completed'}],sendPush:async(owner,event,input)=>movePushes.push(input),now:()=>now})
assert.deepEqual(movePushes.map(n=>n.title).sort(),['Bridge successful','Swap successful'])
console.log('PASS standalone bridge and swap each send one scoped push; all underlying sends and receipts remain silent.')

const giftPushes=[],giftHash='0x'+'f'.repeat(64)
const giftDeps={configured:()=>true,listOwners:async()=>['gift-owner'],readWallets:async()=>[],listActions:async()=>[{action:'gift.sent',metadata:{txHash:giftHash}}],listRequests:async()=>[],readActivity:async()=>[row({txHash:giftHash,direction:'out',amount:'0.1',recipient:'escrow'}),row({txHash:giftHash,eventId:'gift-fee',direction:'out',amount:'0.00025',recipient:'treasury'})],readContext:async()=>[{...row({txHash:giftHash,direction:'out',amount:'0.1'}),eventId:'gift-parent',source:'gift',paycrestStatus:'completed',feeAmount:'0.00025'}],sendPush:async(owner,event,input)=>giftPushes.push(input),now:()=>now}
await runPocketMoneyPushWorker(giftDeps)
assert.equal(giftPushes.length,1);assert.equal(giftPushes[0].title,'Gift funded');assert.equal(giftPushes[0].body,'Your USDC 0.1 gift is ready to share.')
giftPushes.length=0;await runPocketMoneyPushWorker({...giftDeps,readContext:async()=>[]});assert.equal(giftPushes.length,0,'Gift action suppresses raw debit/fee even while context catches up')
const {EVM_PLATFORM_TREASURY}=await import('../src/lib/platformFees.ts')
console.log('PASS gift funding emits one scoped push; underlying principal and fee transfers stay silent even during context delay.')
const feePushes=[]
await runPocketMoneyPushWorker({...giftDeps,listActions:async()=>[],readContext:async()=>[],readActivity:async()=>[row({txHash:outgoingHash,payer:'0xpayer',direction:'out',recipient:'0xrecipient',amount:'1'}),row({txHash:outgoingHash,payer:'0xpayer',eventId:'ordinary-fee',direction:'out',recipient:EVM_PLATFORM_TREASURY,amount:'0.0025'})],sendPush:async(owner,event,input)=>feePushes.push(input)})
assert.equal(feePushes.length,1);assert.equal(feePushes[0].body,'USDC 1 sent on Base.');assert(!JSON.stringify(feePushes).includes('0.0025'))
console.log('PASS normal USDC send emits one principal push and no platform-fee push.')

const suppressed=[]
await runPocketMoneyPushWorker({...giftDeps,listActions:async()=>[{action:'wallet.native-swap',metadata:{txHash:giftHash}}],readContext:async()=>[],readActivity:async()=>[row({txHash:giftHash,direction:'out',assetSymbol:'USDT'}),row({txHash:giftHash,direction:'in',assetSymbol:'SOL'})],sendPush:async(owner,event,input)=>suppressed.push(input)})
assert.equal(suppressed.length,0,'Native swap suppresses transfer legs even before context is indexed')
console.log('PASS native swap journal suppresses duplicate transfer pushes during delayed context')

// Every exchange network: transfer indexing may beat destination reconciliation.
for(const chain of ['base','arc','arbitrum','ethereum','polygon','solana','bsc','xlayer']){
 for(const asset of ['USDC','USDT']){
  let actions=[{ownerId:'race',action:chain==='bsc'?'wallet.bsc-bridge':chain==='xlayer'?'wallet.xlayer-bridge':asset==='USDT'?'wallet.usdt-bridge':'wallet.bridge',status:'submitted',createdAt:now-60_000,metadata:{source:'other',destination:chain,assetSymbol:asset,txHash:sourceHash}}]
  let held=[],sent=[],clock=now
  const deps={configured:()=>true,listOwners:async()=>['race'],readWallets:async()=>[],listActions:async()=>actions,listRequests:async()=>[],readContext:async()=>[],readDeferred:async()=>held,saveDeferred:async(owner,rows)=>{held=rows},readActivity:async()=>[row({chain,assetSymbol:asset,txHash:mintHash,direction:'in'})],sendPush:async(owner,id,n)=>sent.push(n),now:()=>clock}
  await runPocketMoneyPushWorker(deps);assert.equal(sent.length,0,chain+' '+asset+' must wait for journal');assert.equal(held.length,1)
  actions=[{...actions[0],status:'completed',metadata:{...actions[0].metadata,destinationTxHash:mintHash}}]
  await runPocketMoneyPushWorker(deps);assert.equal(sent.length,0);assert.equal(held.length,0)
  // A genuine external deposit deferred on the same route is released even after lookback.
  actions=[{...actions[0],status:'submitted',metadata:{...actions[0].metadata,destinationTxHash:undefined}}]
  await runPocketMoneyPushWorker(deps);clock+=20*60_000
  actions=[{...actions[0],status:'completed',metadata:{...actions[0].metadata,destinationTxHash:outgoingHash}}]
  await runPocketMoneyPushWorker({...deps,readActivity:async()=>[]});assert.equal(sent.length,1);assert.equal(held.length,0)
 }
}
console.log('PASS all eight networks and both stablecoins: delayed internal arrivals stay silent; unrelated deposits survive delayed reconciliation.')
// Journal updated after the initial read must be used for suppression.
let reads=0;const raced=[]
await runPocketMoneyPushWorker({...giftDeps,listActions:async()=>++reads===1?[]:[{action:'wallet.bsc-bridge',status:'completed',metadata:{txHash:sourceHash,destinationTxHash:mintHash}}],readContext:async()=>[],readActivity:async()=>[row({txHash:mintHash,direction:'in'})],sendPush:async(owner,id,n)=>raced.push(n)})
assert.equal(raced.length,0)
console.log('PASS fresh journal re-read closes chain-indexing race.')

// A provider event must reach push even after it falls outside the live scan.
let queued=[row({txHash:oldHash,direction:'in',payer:'0xexternal',ts:now-60*60_000})],attempts=0,accept=false
const eventDeps={configured:()=>true,listOwners:async()=>['event-owner'],readActivity:async()=>[],readWallets:async()=>[],listActions:async()=>[],listRequests:async()=>[],readContext:async()=>[],readEventPushes:async()=>queued,acknowledgeEventPushes:async(owner,ids)=>{queued=queued.filter(r=>!ids.includes(r.eventId))},sendPush:async()=>{attempts++;return accept},now:()=>now}
await runPocketMoneyPushWorker(eventDeps);assert.equal(attempts,1);assert.equal(queued.length,1,'failed delivery remains durable')
accept=true;await runPocketMoneyPushWorker(eventDeps);assert.equal(attempts,2);assert.equal(queued.length,0,'successful delivery acknowledges the event')
await runPocketMoneyPushWorker(eventDeps);assert.equal(attempts,2)
queued=[row({txHash:incomingHash,direction:'in',payer:'0xmine',ts:now-3600000})]
await runPocketMoneyPushWorker({...eventDeps,readWallets:async()=>[{network:'base',walletAddress:'0xmine'}]});assert.equal(queued.length,0);assert.equal(attempts,2,'own-wallet suppression still applies')
console.log('PASS durable wallet event pushes survive old timestamps and failed sends, acknowledge success, and preserve own-wallet suppression')
queued=[row({txHash:oldHash,direction:'in',payer:'0xexternal',ts:now-3600000})]
await runPocketMoneyPushWorker({...eventDeps,listActions:async()=>[{action:'wallet.bridge',status:'completed',createdAt:now-86400000,updatedAt:now-86340000,metadata:{source:'polygon',destination:'base',assetSymbol:'USDC'}}]})
assert.equal(attempts,3);assert.equal(queued.length,0,'old completed bridge releases durable external deposit')
console.log('PASS old completed bridges cannot indefinitely hold new external event pushes')

// Cross routes live in their own journal, not legacy action rows.
let crossContext={eventId:'pocket-cross-bridge:test',source:'wallet-bridge',chain:'base',destination:'arbitrum',assetSymbol:'USDC',destinationAsset:'USDT',amount:'0.2',paycrestStatus:'processing',txHash:sourceHash,ts:now-60000};
let crossHeld=[];const crossPushes=[];
const crossDeps={...eventDeps,readEventPushes:async()=>[],readActivity:async()=>[row({txHash:mintHash,chain:'arbitrum',assetSymbol:'USDT',amount:'0.177184',direction:'in'})],readContext:async()=>[crossContext],readDeferred:async()=>crossHeld,saveDeferred:async(owner,rows)=>{crossHeld=rows},sendPush:async(owner,id,n)=>{crossPushes.push(n);return true}};
await runPocketMoneyPushWorker(crossDeps);assert.equal(crossPushes.length,0);assert.equal(crossHeld.length,1);
crossContext={...crossContext,paycrestStatus:'completed',receivedAmount:'0.177184',destinationTxHash:mintHash,statusUpdatedAt:now};
await runPocketMoneyPushWorker(crossDeps);assert.equal(crossPushes.length,1);assert.equal(crossHeld.length,0);assert.equal(crossPushes[0].title,'Bridge successful');assert.match(crossPushes[0].body,/0.177184 USDT on Arbitrum/);
console.log('PASS cross-journal arrival deferred and replaced by one verified bridge completion notification.');

for(const state of ['settling','completed']){
 const notices=[]
 const deposit={id:'fixture',credit:'998000',hash:billHash,state,credited_ms:state==='completed'?now:null}
 await runPocketMoneyPushWorker({configured:()=>true,listOwners:async()=>['cash'],readWallets:async()=>[],listActions:async()=>[],listRequests:async()=>[],
  readDisplayCurrency:async()=>'USDC',cashEvents:async()=>[deposit],
  readActivity:async()=>[row({txHash:sourceHash,direction:'out'}),row({txHash:mintHash,direction:'in'}),row({txHash:billHash,direction:'out'})],
  readContext:async()=>[{...row({txHash:sourceHash,direction:'out'}),source:'wallet-bridge',chain:'base',destination:'arc',activityLabel:'Cash top-up',destinationTxHash:mintHash,paycrestStatus:'completed'}],
  sendPush:async(owner,event,input)=>{notices.push(input);return true},now:()=>now})
 assert.deepEqual(notices.map(x=>x.title),state==='completed'?['Cash added']:[])
 if(notices.length)assert.equal(notices[0].eventId,'pocket-payment:gateway:fixture:completed')
}
console.log('PASS Arc top-up: bridge and deposit debits silent, notification only after verified credit')

let running=0,peak=0
const seen=[]
const batch=await runPocketMoneyPushWorker({...giftDeps,listOwners:async()=>['a','b','c','d'],selectOwners:async ids=>ids,
 listActions:async()=>[],readContext:async()=>[],readActivity:async id=>{
   running++;peak=Math.max(peak,running);seen.push(id)
   await new Promise(resolve=>setTimeout(resolve,10))
   running--;return []
 }})
assert.equal(batch.errors,0)
assert.equal(peak,2)
assert.deepEqual(seen.sort(),['a','b','c','d'])
console.log('PASS two concurrent owner scans')
