import {Connection, PublicKey, VersionedTransaction} from '@solana/web3.js'
import bs58 from 'bs58'
import {getRpc} from '../relay-solana.js'
import {recordCirclePocketAction, type CirclePocketActionRecord} from '../circle-pocket-action-journal.js'
import {verifyWorldWalletSignature} from './world-prediction-signature.js'
import {submitToWorldLander} from './world-prediction-lander.js'
import {worldOrderStatus} from './world-predictions.js'
import {openWorldOrder, type WorldOrderQuote} from './world-prediction-quote.js'

const defaults = {rpc: () => new Connection(getRpc(), 'confirmed'), record: recordCirclePocketAction, now: Date.now, submit: submitToWorldLander, orderStatus: worldOrderStatus}

export async function reconcileWorldOrder(record: CirclePocketActionRecord, overrides: Partial<typeof defaults> = {}) {
  const d = {...defaults, ...overrides}
  if (record.action !== 'wallet.world-order' || record.metadata?.network !== 'solana') throw Error('Invalid World order record.')
  if (['completed','failed','cancelled','not_submitted'].includes(record.status)) {
    const diagnosticsCheckedAt=Number(record.metadata?.failureDetailsCheckedAt||0)
    if(record.status==='failed'&&record.metadata?.txHash&&(!record.metadata.failureReason||!record.metadata.actualFeeLamports)&&(!diagnosticsCheckedAt||d.now()-diagnosticsCheckedAt>=300_000)){
      const failureDetailsCheckedAt=String(d.now())
      try{
        const failedTx=await d.rpc().getTransaction(record.metadata.txHash,{commitment:'confirmed',maxSupportedTransactionVersion:0})
        if(failedTx?.meta){
          const failureReason=record.metadata.failureReason||(failedTx.meta.err
            ?failedTx.meta.logMessages?.some(line=>/SlippageLimitExceeded|Slippage limit exceeded/i.test(line))?'price_moved':'transaction_failed'
            :record.metadata.direction==='sell'?'order_expired':'unknown_failure')
          const actualFeeLamports=failedTx.meta.fee
          const enriched=await d.record({...record,status:'failed',metadata:{...record.metadata,failureReason,failureDetailsCheckedAt,...(Number.isSafeInteger(actualFeeLamports)&&actualFeeLamports>=0?{actualFeeLamports:String(actualFeeLamports)}:{})}})
          return {status:enriched.status,txHash:enriched.metadata?.txHash,amountOut:enriched.metadata?.amountOut,filledInputUnits:enriched.metadata?.filledInputUnits,partialFill:enriched.metadata?.partialFill==='true',failureReason:enriched.metadata?.failureReason,actualFeeLamports:enriched.metadata?.actualFeeLamports}
        }
        await d.record({...record,status:'failed',metadata:{...record.metadata,failureDetailsCheckedAt}})
      }catch{
        try{await d.record({...record,status:'failed',metadata:{...record.metadata,failureDetailsCheckedAt}})}catch{ /* Preserve the terminal status if diagnostics cannot be saved. */ }
      }
    }
    return {status: record.status, txHash: record.metadata?.txHash, amountOut: record.metadata?.amountOut, filledInputUnits:record.metadata?.filledInputUnits, partialFill:record.metadata?.partialFill==='true', failureReason:record.metadata?.failureReason,actualFeeLamports:record.metadata?.actualFeeLamports}
  }
  const q = openWorldOrder(record.metadata.quoteToken || '', record.ownerId, d.now(), true)
  if (record.idempotencyKey !== 'pocket:world-order:' + q.id || record.metadata.walletAddress !== q.walletAddress) {
    throw Error('World order reference mismatch.')
  }
  const rpc = d.rpc()
  if (await rpc.getGenesisHash() !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw Error('Wrong Solana network.')

  const raw = record.metadata.signedTransaction, hash = record.metadata.txHash
  const finish = async (status: 'completed'|'failed'|'not_submitted', amountOut?: string, filledInputUnits?:string, failureReason?:string, actualFeeLamports?:number) => {
    const partialFill=Boolean(filledInputUnits&&q.inputUnits&&BigInt(filledInputUnits)<BigInt(q.inputUnits))
    const saved = await d.record({...record, status, metadata: {...record.metadata, ...(amountOut ? {amountOut} : {}),...(filledInputUnits?{filledInputUnits}:{}),...(partialFill?{partialFill:'true'}:{}),...(failureReason?{failureReason}:{}),...(Number.isSafeInteger(actualFeeLamports)&&actualFeeLamports!>=0?{actualFeeLamports:String(actualFeeLamports)}:{}),...(status==='not_submitted'?{approvalOutcome:'signature_not_found_after_blockhash_expiry'}:{})}})
    return {status: saved.status, txHash: saved.metadata?.txHash, amountOut: saved.metadata?.amountOut, filledInputUnits:saved.metadata?.filledInputUnits, partialFill:saved.metadata?.partialFill==='true', failureReason:saved.metadata?.failureReason,actualFeeLamports:saved.metadata?.actualFeeLamports}
  }
  const reconcileAsyncSale = async () => {
    let order: Awaited<ReturnType<typeof worldOrderStatus>>
    try { order = await d.orderStatus(hash!) }
    catch { return {status:'pending',txHash:hash} }
    if (order.status === 'failed' || order.status === 'expired') return finish('failed',undefined,undefined,'order_expired')
    if (order.status !== 'closed') return {status:'pending',txHash:hash}
    if (!order.fills.length || !q.inputUnits || !(q.minimumOutputUnits || q.minimumOutcomeUnits)) return {status:'pending',txHash:hash}
    const fills=order.fills as Array<{inputUnits:string;outputUnits:string}>
    const filledInput:bigint=fills.reduce((sum,fill)=>sum+BigInt(fill.inputUnits),0n)
    const filledOutput:bigint=fills.reduce((sum,fill)=>sum+BigInt(fill.outputUnits),0n)
    const requestedInput = BigInt(q.inputUnits)
    const minimumOutput = BigInt(q.minimumOutputUnits || q.minimumOutcomeUnits)
    if (filledInput <= 0n || filledInput > requestedInput || filledOutput <= 0n ||
        filledOutput * requestedInput < minimumOutput * filledInput) {
      return {status:'pending',txHash:hash}
    }
    const saved = await d.record({...record,status:'completed',metadata:{...record.metadata,filledInputUnits:filledInput.toString(),amountOut:filledOutput.toString(),...(filledInput<requestedInput?{partialFill:'true'}:{})}})
    return {status:saved.status,txHash:saved.metadata?.txHash,amountOut:saved.metadata?.amountOut,filledInputUnits:saved.metadata?.filledInputUnits,partialFill:saved.metadata?.partialFill==='true'}
  }

  if (hash && raw) {
    // Validate stored artifacts still agree before trusting any status transition.
    const wallet = new PublicKey(q.walletAddress)
    verifyWorldWalletSignature(q.reviewedTransaction, raw, wallet)
    const derived = bs58.encode(VersionedTransaction.deserialize(Buffer.from(raw, 'base64')).signatures[0])
    if (derived !== hash) throw Error('Invalid World order signature.')

    const statuses = (await rpc.getSignatureStatuses([hash], {searchTransactionHistory: true})).value
    const state = statuses[0]
    if (state) {
      if (state.err) {
        let failureReason='transaction_failed', actualFeeLamports:number|undefined
        try {
          const failedTx=await rpc.getTransaction(hash,{commitment:'confirmed',maxSupportedTransactionVersion:0})
          actualFeeLamports=failedTx?.meta?.fee
          if(failedTx?.meta?.logMessages?.some(line=>/SlippageLimitExceeded|Slippage limit exceeded/i.test(line)))failureReason='price_moved'
        } catch { /* The confirmed signature error remains authoritative if logs are unavailable. */ }
        return finish('failed',undefined,undefined,failureReason,actualFeeLamports)
      }
      if (state.confirmationStatus === 'confirmed' || state.confirmationStatus === 'finalized') {
        if ((q.direction || 'buy') === 'sell' && q.executionMode === 'async') {
          return reconcileAsyncSale()
        }
        const tx=await rpc.getTransaction(hash,{commitment:'confirmed',maxSupportedTransactionVersion:0}).catch(()=>null)
        if(!tx?.meta||!q.inputMint||!q.outputMint||!q.inputUnits||!(q.minimumOutputUnits||q.minimumOutcomeUnits))return {status:'pending',txHash:hash}
        const ownedAmount=(entries:typeof tx.meta.preTokenBalances,mint:string):bigint|null=>{
          if(!entries)return null
          const matching=entries.filter(entry=>entry.mint===mint&&entry.owner===wallet.toBase58())
          if(!matching.length)return 0n
          try{let total=0n;for(const entry of matching)total+=BigInt(entry.uiTokenAmount.amount);return total}catch{return null}
        }
        const inputBefore=ownedAmount(tx.meta.preTokenBalances,q.inputMint)
        const inputAfter=ownedAmount(tx.meta.postTokenBalances,q.inputMint)
        const outputBefore=ownedAmount(tx.meta.preTokenBalances,q.outputMint)
        const outputAfter=ownedAmount(tx.meta.postTokenBalances,q.outputMint)
        if(inputBefore===null||inputAfter===null||outputBefore===null||outputAfter===null)return {status:'pending',txHash:hash}
        const filledInput=inputBefore-inputAfter,received=outputAfter-outputBefore
        const requestedInput=BigInt(q.inputUnits)
        const minimumOutput=BigInt(q.minimumOutputUnits||q.minimumOutcomeUnits)
        if(filledInput<=0n||filledInput>requestedInput||received<=0n||received*requestedInput<minimumOutput*filledInput)return {status:'pending',txHash:hash}
        return finish('completed',received.toString(),filledInput.toString())
      }
      return {status: 'pending', txHash: hash}
    }
    // Not yet seen on chain. If blockhash still valid, keep pending; otherwise closed as not_submitted.
    const stillValid = await rpc.isBlockhashValid(q.blockhash, {commitment: 'finalized'})
    if (stillValid.value) return {status: 'pending', txHash: hash}
    // Give indexers time to expose a landed signature after the blockhash expires.
    if (d.now() - Number(record.metadata.landerAttemptedAt || record.updatedAt) < 60_000) return {status: 'pending', txHash: hash}
    if ((q.direction||'buy')==='sell'&&q.executionMode==='async') return reconcileAsyncSale()
    return finish('not_submitted')
  }

  // No signed bytes means this route never broadcast a transaction. Keep the
  // wallet reserved only while the reviewed transaction's blockhash is still
  // valid; after finality proves it expired, release the abandoned approval.
  // Do not use the short quote TTL here: Solana blockhash validity is the
  // authoritative boundary for whether the old transaction can still land.
  if (!raw && !hash) {
    const stillValid = await rpc.isBlockhashValid(q.blockhash, {commitment: 'finalized'})
    if (!stillValid.value) {
      const saved = await d.record({...record, status: 'not_submitted', metadata: {...record.metadata, approvalOutcome: 'expired'}})
      return {status: saved.status}
    }
    return {status: 'awaiting_approval', challengeId: record.metadata.challengeId}
  }

  // Partial signed evidence is not enough to release the lock or submit again.
  return {status: 'pending', ...(hash ? {txHash: hash} : {})}
}

export async function broadcastWorldOrder(record: CirclePocketActionRecord, raw: string, hash: string, q: WorldOrderQuote, overrides: Partial<typeof defaults> = {}) {
  const d = {...defaults, ...overrides}
  const outcome = await d.submit(raw)
  // Persist the Lander outcome for audit. The result is advisory only; chain status is authoritative.
  const noteKey = 'landerOutcome'
  const summary = outcome.kind === 'accepted'
    ? 'accepted:' + outcome.signature
    : outcome.kind === 'rpc_error' ? 'rpc_error:' + (outcome.code ?? 'null') + ':' + outcome.message.slice(0, 120)
    : outcome.kind === 'http_error' ? 'http_error:' + outcome.status + ':' + outcome.body.slice(0, 120)
    : 'network_error:' + outcome.message.slice(0, 120)
  const note = Object.assign({}, record.metadata, {[noteKey]: summary.slice(0, 500), landerAttemptedAt: String(d.now())})
  // The Lander's accepted signature is trusted for logging only; derive hash from signed bytes.
  if (outcome.kind === 'accepted' && outcome.signature !== hash) {
    note.landerSignatureMismatch = outcome.signature
  }
  if (outcome.kind === 'rpc_error' && outcome.code === -32002) {
    const failureReason = /SlippageLimitExceeded|Slippage limit exceeded/i.test(outcome.message) || outcome.logs?.some(line => /SlippageLimitExceeded|Slippage limit exceeded/i.test(line))
      ? 'price_moved_preflight'
      : 'preflight_failed'
    await d.record({...record, status: 'not_submitted', metadata: {...note, failureReason, approvalOutcome: 'preflight_rejected'}})
    return
  }
  await d.record({...record, metadata: note})
}
