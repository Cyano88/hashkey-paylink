import {yearSeries} from './year-contract.js'
import type {Request, Response} from 'express'
import {randomUUID} from 'node:crypto'
import {Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction} from '@solana/web3.js'
import bs58 from 'bs58'
import {getRpc} from '../relay-solana.js'
import {verifiedPrivyUser, circleLinkKey, readCircleLink} from '../privy-circle-link.js'
import {claimCirclePocketAction, findCirclePocketAction, listCirclePocketActions, recordCirclePocketAction} from '../circle-pocket-action-journal.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {createCircleNativeSolanaChallenge} from '../circle-solana-email.js'
import {settlementMint,currentBitcoinMarket, inspectBitcoinOrder} from './world-predictions.js'
import {verifyWorldWalletSignature} from './world-prediction-signature.js'
import {openWorldOrder, sealWorldOrder, worldOrderReview, WORLD_QUOTE_TTL_MS, type WorldOrderQuote} from './world-prediction-quote.js'
import {reconcileWorldOrder, broadcastWorldOrder} from './world-prediction-reconciliation.js'

const actionName = 'wallet.world-order'
const associatedTokenProgram = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const tokenPrograms = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'])
const usdcMintAddress = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

const defaults = {
  identity: verifiedPrivyUser,
  readLink: readCircleLink,
  claim: claimCirclePocketAction,
  find: findCirclePocketAction,
  list: listCirclePocketActions,
  record: recordCirclePocketAction,
  approval: consumePocketPaymentApproval,
  challenge: createCircleNativeSolanaChallenge,
  rpc: () => new Connection(getRpc(), 'confirmed'),
  market: currentBitcoinMarket,
  inspect: inspectBitcoinOrder,
  reconcile: reconcileWorldOrder,
  broadcast: broadcastWorldOrder,
  now: Date.now,
  enabled: () => {
    const key = (process.env.WORLD_API_KEY || '').trim()
    const secret = (process.env.POCKET_WORLD_QUOTE_SECRET || '').trim()
    return Boolean(key && secret.length >= 32)
  },
}

export type WorldOrderHandlerOverrides = Partial<typeof defaults>

export function createWorldOrderHandler(overrides: WorldOrderHandlerOverrides = {}) {
  const d = {...defaults, ...overrides}

  return async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      if (!['GET', 'POST'].includes(req.method)) return res.status(405).json({ok: false, error: 'Method not allowed.'})
      if (!d.enabled()) return res.status(404).json({ok: false, error: 'World orders are not available.'})
      const {userId: ownerId} = await d.identity(req)
      const link = await d.readLink(circleLinkKey(ownerId, 'solana', 'payment'))
      if (!link || link.privyUserId !== ownerId || link.chain !== 'solana' || (link.purpose ?? 'payment') !== 'payment' || link.circleBlockchain !== 'SOL') {
        return res.status(409).json({ok: false, error: 'Reconnect your Solana wallet.'})
      }

      if (req.method === 'GET') {
        const pending = (await d.list(ownerId, 500, actionName, true))
          .filter(r => r.metadata?.network === 'solana' && ['started', 'submitted'].includes(r.status) && r.metadata?.quoteToken)
          .map(r => ({
            quoteToken: r.metadata!.quoteToken!,
            review: worldOrderReview(openWorldOrder(r.metadata!.quoteToken!, ownerId, d.now(), true)),
            challengeId: r.metadata?.challengeId,
            hasSignedTransaction: Boolean(r.metadata?.signedTransaction),
            txHash: r.metadata?.txHash,
          }))
        return res.json({ok: true, enabled: true, pending})
      }

      const action = req.body?.action
      if (!['quote', 'execute', 'submit', 'status', 'cancel'].includes(action)) {
        return res.status(400).json({ok: false, error: 'Unsupported order action.'})
      }

      const rpc = d.rpc()
      if (await rpc.getGenesisHash() !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw Error('Wrong Solana network.')

      if (action === 'quote') {
        const requestedSide = req.body.side
        if (requestedSide !== 'up' && requestedSide !== 'down') throw Object.assign(Error('Choose a side.'), {status: 400})
        const side: 'up'|'down' = requestedSide
        if (req.body.direction === 'sell') throw Object.assign(Error('Selling prediction positions is not available yet.'), {status: 404})
        const direction = 'buy' as const
        const payment = req.body.payment ?? 'USDC'
        if (payment !== 'USDC' && payment !== 'CASH') throw Object.assign(Error('Invalid payment asset.'), {status:400})
        const expectedMint = payment === 'CASH' ? settlementMint : usdcMintAddress
        let inputUnits = String(req.body.inputUnits || '')
        const series = typeof req.body.series === 'string' && req.body.series.length > 0 ? String(req.body.series) : 'WXBTC60M'
        if (!/^[1-9][0-9]{0,14}$/.test(inputUnits)) throw Object.assign(Error('Enter a valid prediction amount.'), {status: 400})
        if (typeof req.body.ticker !== 'string') throw Object.assign(Error('Missing market.'), {status: 400})
        const market = await d.market(series,req.body.ticker)
        if (req.body.ticker !== market.ticker) throw Object.assign(Error('This market closed. Open the next market.'), {status: 409})
        if (d.now() >= market.closesAt * 1000) throw Object.assign(Error('This market closed. Open the next market.'), {status: 409})

        const wallet = new PublicKey(link.circleWalletAddress)
        if(yearSeries(series)&&!(side==='up'?market.yesAsk:market.noAsk))throw Object.assign(Error('No offer for this outcome. Choose another side or check again later.'),{status:422})
        const outcomeMint = new PublicKey(market[side])
        let reviewed: string | null = null
        let blockhash: string | null = null
        let feeLamports: number | null = null
        let fundingLamports: number | null = null
        let needsSol = false
        let shortfallLamports = 0
        let sufficientBalance = false
        let economicEffectsVerified = false
        let verificationIssue = 'not_checked'

        const existingBalance = await rpc.getBalance(wallet).catch(() => null)
        const missingPayer = existingBalance === 0

        const inspected = await d.inspect(market, side, inputUnits, wallet, async (envelope, minimumOutputUnits, order) => {
          try {
            reviewed = Buffer.from(envelope.serialize()).toString('base64')
            blockhash = envelope.message.recentBlockhash
            const inputMint = new PublicKey(order.inputMint)
            const outputMint = new PublicKey(order.outputMint)
            const [inputInfo,outputInfo] = await Promise.all([rpc.getAccountInfo(inputMint),rpc.getAccountInfo(outputMint)])
            if (!inputInfo || !outputInfo || !tokenPrograms.has(inputInfo.owner.toBase58()) || !tokenPrograms.has(outputInfo.owner.toBase58())) { verificationIssue = 'token_mint_missing_or_unsupported'; return }
            if (inputMint.toBase58() !== expectedMint || outputMint.toBase58() !== market[side]) { verificationIssue = 'buy_mint_mismatch'; return }
            const [sourceAccount] = PublicKey.findProgramAddressSync([wallet.toBuffer(),inputInfo.owner.toBuffer(),inputMint.toBuffer()],associatedTokenProgram)
            const [destinationAccount] = PublicKey.findProgramAddressSync([wallet.toBuffer(),outputInfo.owner.toBuffer(),outputMint.toBuffer()],associatedTokenProgram)
            const before = await rpc.getMultipleAccountsInfoAndContext([wallet, sourceAccount, destinationAccount])
            const tokenAmount = (data: Buffer | undefined, expectedMint: PublicKey) => {
              if (!data) return 0n
              if (data.length < 72 || !data.subarray(0, 32).equals(expectedMint.toBuffer()) ||
                  !data.subarray(32, 64).equals(wallet.toBuffer())) throw Error('Unexpected token account.')
              return data.readBigUInt64LE(64)
            }
            if (tokenAmount(before.value[1]?.data, inputMint) < BigInt(order.inputUnits)) {
              verificationIssue = 'insufficient_prediction_balance'
              return
            }

            // Fee estimate uses World's exact message bytes against a fresh blockhash. The
            // signing envelope is unchanged for the real submission.
            const feeTx = VersionedTransaction.deserialize(envelope.serialize())
            feeTx.message.recentBlockhash = (await rpc.getLatestBlockhash('finalized')).blockhash
            feeLamports = (await rpc.getFeeForMessage(feeTx.message)).value
            const walletFunds = before.value[0]?.lamports ?? 0
            needsSol = feeLamports !== null && walletFunds < feeLamports

            let systemFundingError = false
            let observedDeficit = 0
            let trialTopUp = 0
            const simulateWalletEffects = async (creditWallet: boolean, trialCredit?: number) => {
              let simulation = feeTx
              let openingBalance = walletFunds
              let walletPaysFee = true
              if (creditWallet) {
                const [identity] = await rpc.getSlotLeaders(before.context.slot, 1)
                const payer = new PublicKey(identity)
                const tables = await Promise.all(feeTx.message.addressTableLookups.map(async ({accountKey}) => {
                  const table = await rpc.getAddressLookupTable(accountKey)
                  if (!table.value) throw Error('Lookup table unavailable.')
                  return table.value
                }))
                const original = TransactionMessage.decompile(feeTx.message, {addressLookupTableAccounts: tables})
                if (feeTx.message.getAccountKeys({addressLookupTableAccounts: tables}).keySegments().flat().some(key => key.equals(payer))) return
                const credit = trialCredit ?? 10_000_000
                simulation = new VersionedTransaction(new TransactionMessage({
                  payerKey: payer,
                  recentBlockhash: feeTx.message.recentBlockhash,
                  instructions: [SystemProgram.transfer({fromPubkey: payer, toPubkey: wallet, lamports: credit}), ...original.instructions],
                }).compileToV0Message(tables))
                openingBalance += credit
                walletPaysFee = false
              }
              let estimate: Awaited<ReturnType<typeof rpc.simulateTransaction>> | undefined
              for (let attempt = 0; attempt < 4; attempt++) {
                try {
                  estimate = await rpc.simulateTransaction(simulation, {
                    sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed',
                    minContextSlot: before.context.slot,
                    accounts: {encoding: 'base64', addresses: [wallet.toBase58(), sourceAccount.toBase58(), destinationAccount.toBase58()]},
                  })
                  break
                } catch (error) {
                  if (attempt === 3 || !/minimum context slot has not been reached/i.test(String(error))) throw error
                  await new Promise(resolve => setTimeout(resolve, 350))
                }
              }
              if (!estimate) return
              const after = estimate.value.accounts
              if (estimate.value.err || feeLamports === null || !after?.[0] || !after[1] || (order.executionMode==='sync'&&!after[2])) {
                verificationIssue = estimate.value.err ? 'simulation_error:' + JSON.stringify(estimate.value.err).slice(0, 160) : 'simulation_accounts_missing'
                const failedProgram = estimate.value.logs?.map(line => /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) failed:/.exec(line)?.[1]).find(Boolean)
                systemFundingError = Boolean(estimate.value.err && failedProgram === SystemProgram.programId.toBase58() && estimate.value.logs?.some(line => line === 'Program ' + failedProgram + ' failed: custom program error: 0x1'))
                if (systemFundingError && (!creditWallet || trialCredit !== undefined)) {
                  const message = estimate.value.logs?.find(line => /^Transfer: insufficient lamports [0-9]+, need [0-9]+$/.test(line))
                  const amounts = message?.match(/[0-9]+/g)?.map(Number)
                  if (amounts?.length === 2 && amounts.every(Number.isSafeInteger)) {
                    const deficit = Math.max(0, amounts[1] - amounts[0])
                    if (trialCredit === undefined) observedDeficit = deficit
                    else trialTopUp += deficit
                  }
                }
                if (failedProgram) verificationIssue += ':program=' + failedProgram
                return
              }
              const simulatedData = (index: number) => Buffer.from(after[index]!.data[0], 'base64')
              const beforeInput = tokenAmount(before.value[1]?.data, inputMint)
              const afterInput = tokenAmount(simulatedData(1), inputMint)
              const beforeOutput = tokenAmount(before.value[2]?.data, outputMint)
              const afterOutput = after[2] ? tokenAmount(simulatedData(2), outputMint) : beforeOutput
              if (beforeInput - afterInput !== BigInt(order.inputUnits)) { verificationIssue = 'input_delta_mismatch'; return }
              if (afterOutput===null || (order.executionMode === 'sync' && afterOutput - beforeOutput < BigInt(minimumOutputUnits))) { verificationIssue = 'output_delta_mismatch'; return }
              economicEffectsVerified = true
              const funding = (after[2]?.lamports ?? 0) - (before.value[2]?.lamports ?? 0)
              if (funding >= 0 && openingBalance - after[0].lamports === (walletPaysFee ? feeLamports : 0) + funding) {
                const required = feeLamports + funding
                if (creditWallet && trialCredit === undefined && walletFunds >= required) {
                  verificationIssue = 'funding_shortfall_unconfirmed'
                  if (observedDeficit > 0) {
                    const rentFloor = await rpc.getMinimumBalanceForRentExemption(0)
                    trialTopUp = Math.max(observedDeficit, required + rentFloor - walletFunds)
                  }
                  return
                }
                shortfallLamports = trialCredit === undefined ? Math.max(0, required - walletFunds) : trialTopUp
                fundingLamports = funding
                needsSol = shortfallLamports > 0
                sufficientBalance = !needsSol
              } else verificationIssue = 'sol_delta_mismatch'
            }
            const initialCredit = needsSol
            await simulateWalletEffects(initialCredit)
            if (!initialCredit && systemFundingError) {
              await simulateWalletEffects(true)
              // The simulated sponsor pays the fee. Subtract the original fee from the
              // trial credit to match the wallet balance during a real funded order.
              for (let attempt = 0; attempt < 4 && feeLamports !== null && trialTopUp > feeLamports && trialTopUp <= 10_000_000; attempt++) {
                const candidate = trialTopUp
                await simulateWalletEffects(true, candidate - feeLamports)
                if (trialTopUp === candidate || fundingLamports !== null) break
              }
            }
          } catch (error) { verificationIssue = 'verification_exception:' + (error instanceof Error ? error.message : String(error)).slice(0, 160) }
        }, missingPayer ? 150 : 0, direction, payment)
        if (inspected.inputMint !== expectedMint) throw Object.assign(Error("Payment asset changed. Review this prediction again."), {status:409})

        if (!reviewed || !blockhash) throw Object.assign(Error('World returned no signable transaction.'), {status: 503})
        const swapTerms = 'swapTerms' in inspected ? inspected.swapTerms : undefined
        if (inspected.executionMode === 'async' &&
            !swapTerms?.some((term:{matchesOrderOutput?:boolean;matchesMinimumOutput?:boolean})=>term.matchesOrderOutput&&term.matchesMinimumOutput)) {
          throw Object.assign(Error('The quoted price could not be bound to the signed order. Try again.'), {status: 503})
        }
        if (feeLamports === null || fundingLamports === null || !economicEffectsVerified) {
          console.warn('world-order-cost-check', {series, verificationIssue, feeSet:feeLamports !== null, fundingSet:fundingLamports !== null, economicEffectsVerified})
          if (verificationIssue === 'insufficient_prediction_balance') {
            throw Object.assign(Error(payment==='CASH'?'Deposit into your World balance or enter a smaller amount.':'Your Solana USDC balance is below this amount. Enter a smaller amount or add USDC.'), {status: 409})
          }
          throw Object.assign(Error('Order cost could not be verified. Try again shortly.'), {status: 503})
        }

        const quote: WorldOrderQuote = {
          id: randomUUID(),
          ownerId,
          walletId: link.circleWalletId,
          walletAddress: link.circleWalletAddress,
          ticker: market.ticker,
          series,
          side,
          direction,
          inputUnits: inspected.inputUnits,
          outcomeUnits: inspected.outcomeUnits,
          minimumOutcomeUnits: inspected.minimumOutcomeUnits,
          inputMint: inspected.inputMint,
          outputMint: inspected.outputMint,
          outputUnits: inspected.outputUnits,
          minimumOutputUnits: inspected.minimumOutputUnits,
          executionMode: inspected.executionMode,
          reviewedTransaction: reviewed,
          blockhash,
          feeLamports,
          fundingLamports,
          issuedAt: d.now(),
          expiresAt: d.now() + WORLD_QUOTE_TTL_MS,
        }
        return res.json({
          ok: true,
          quote: worldOrderReview(quote),
          quoteToken: sufficientBalance ? sealWorldOrder(quote) : null,
          shortfallLamports,
          needsSol,
          sufficientBalance,
          closesAt: market.closesAt,
        })
      }

      const token = String(req.body.quoteToken || '')
      const q = openWorldOrder(token, ownerId, d.now(), true)
      if (q.walletId !== link.circleWalletId || q.walletAddress !== link.circleWalletAddress) {
        return res.status(409).json({ok: false, error: 'Your Solana wallet changed. Preview this order again.'})
      }
      const key = 'pocket:world-order:' + q.id
      const existing = await d.find(ownerId, key, actionName)

      if (existing?.status === 'not_submitted' && existing.metadata?.approvalOutcome === 'preflight_rejected') {
        return res.json({ok:true, status:'not_submitted', failureReason:existing.metadata.failureReason})
      }
      if (existing && ['cancelled', 'not_submitted'].includes(existing.status) && !existing.metadata?.txHash) {
        return res.json({ok: true, status: 'not_submitted', reason: 'cancelled'})
      }

      if (action === 'cancel') {
        if (existing && !existing.metadata?.txHash && !existing.metadata?.signedTransaction) {
          const saved = await d.record({...existing, status: 'cancelled', metadata: {...existing.metadata!, approvalOutcome: 'cancelled'}})
          return res.json({ok: true, status: saved.metadata?.txHash ? 'pending' : saved.status === 'cancelled' ? 'not_submitted' : saved.status, reason: 'cancelled'})
        }
        if (existing?.metadata?.signedTransaction || existing?.metadata?.txHash) {
          return res.json({ok: true, ...(await d.reconcile(existing))})
        }
        return res.json({ok: true, status: 'not_submitted', reason: 'cancelled'})
      }

      if (action === 'execute') {
        if (existing) return res.json({ok: true, status: existing.status, challengeId: existing.metadata?.challengeId, txHash: existing.metadata?.txHash})
        if (d.now() >= q.expiresAt) return res.status(409).json({ok: false, error: 'This review expired. Preview a fresh price.'})
        if (!await d.approval(String(req.headers['x-pocket-payment-approval'] || ''), ownerId)) {
          return res.status(403).json({ok: false, error: 'Confirm with your PIN or fingerprint.'})
        }
        const blockhashValid = await rpc.isBlockhashValid(q.blockhash, {commitment: 'finalized'}).catch(() => ({value: false}))
        if (!blockhashValid.value) {
          return res.status(409).json({ok: false, error: 'This order expired before submission. Preview a fresh price.'})
        }
        const direction = q.direction || 'buy'
        const metadata: Record<string, string> = {
          network: 'solana',
          quoteToken: token,
          walletAddress: q.walletAddress,
          ticker: q.ticker,
          ...(q.series ? {series: q.series} : {}),
          side: q.side,
          direction,
          amount: q.inputUnits,
          assetSymbol: direction === 'buy' ? (q.inputMint===settlementMint?'CASH':'USDC') : q.side === 'up' ? 'Up' : 'Down',
          inputMint: q.inputMint || usdcMintAddress,
          outputMint: q.outputMint || (q.side === 'up' ? 'YES' : 'NO'),
          outputUnits: q.outputUnits || q.outcomeUnits,
          minimumOutputUnits: q.minimumOutputUnits || q.minimumOutcomeUnits,
          executionMode: q.executionMode || 'sync',
          toAsset: direction === 'buy' ? (q.side === 'up' ? 'YES' : 'NO') : 'CASH',
          outcomeUnits: q.outcomeUnits,
          minimumOutcomeUnits: q.minimumOutcomeUnits,
          intentFingerprint: 'world:' + direction + ':' + q.walletId + ':' + q.ticker + ':' + q.side + ':' + q.inputUnits,
        }
        const claim = await d.claim({
          ownerId, idempotencyKey: key, action: actionName, metadata,
          dedupe: {metadataKey: 'intentFingerprint', metadataValue: metadata.intentFingerprint, statuses: ['started', 'submitted']},
        })
        if (!claim.claimed) return res.status(409).json({ok: false, error: 'An order from this wallet is still being checked.'})

        let challenge: Awaited<ReturnType<typeof d.challenge>>
        try {
          challenge = await d.challenge({
            walletId: q.walletId,
            walletAddress: q.walletAddress,
            userToken: String(req.body.circleUserToken || ''),
            rawTransaction: q.reviewedTransaction,
            purpose: (q.direction||'buy')==='sell'?'prediction-sale':'prediction',
          })
        } catch (reason) {
          await d.record({ownerId, idempotencyKey: key, action: actionName, status: 'not_submitted', metadata})
          throw reason
        }
        if (!challenge.challengeId) {
          await d.record({ownerId, idempotencyKey: key, action: actionName, status: 'not_submitted', metadata})
          throw Error('Missing prediction approval.')
        }
        await d.record({
          ownerId, idempotencyKey: key, action: actionName, status: 'submitted', resourceId: q.id,
          metadata: {...metadata, challengeId: challenge.challengeId},
        })
        return res.json({ok: true, challengeId: challenge.challengeId})
      }

      if (!existing) return res.json({ok: true, status: 'not_submitted'})
      if (['completed', 'failed'].includes(existing.status)) {
        return res.json({ok: true, status: existing.status, txHash: existing.metadata?.txHash, amountOut: existing.metadata?.amountOut, filledInputUnits:existing.metadata?.filledInputUnits, partialFill:existing.metadata?.partialFill==='true', failureReason:existing.metadata?.failureReason})
      }

      if (action === 'submit') {
        if (!existing.metadata?.challengeId) throw Error('Prediction approval is not ready.')
        const raw = String(req.body.signedTransaction || '')
        if (!raw) throw Object.assign(Error('Missing signed transaction.'), {status: 400})
        const wallet = new PublicKey(q.walletAddress)
        verifyWorldWalletSignature(q.reviewedTransaction, raw, wallet)
        const hash = bs58.encode(VersionedTransaction.deserialize(Buffer.from(raw, 'base64')).signatures[0])
        if (existing.metadata.txHash && existing.metadata.txHash !== hash) throw Error('Order signature changed.')

        if (existing.metadata.txHash || existing.metadata.signedTransaction) {
          return res.json({ok:true, ...(await d.reconcile(existing))})
        }
        const broadcastClaim = randomUUID()
        // Persist the signed artifacts before broadcasting. Lander may accept, time out, or
        // silently succeed; the authoritative confirmation comes from Solana.
        const saved = await d.record({
          ...existing,
          status: 'submitted',
          metadata: {...existing.metadata, signedTransaction: raw, txHash: hash, broadcastClaim},
        })
        if (['cancelled', 'not_submitted'].includes(saved.status) && !saved.metadata?.txHash) {
          return res.json({ok: true, status: 'not_submitted', reason: 'cancelled'})
        }
        if (['completed', 'failed'].includes(saved.status)) {
          return res.json({ok: true, status: saved.status, txHash: saved.metadata?.txHash, amountOut: saved.metadata?.amountOut, filledInputUnits:saved.metadata?.filledInputUnits, partialFill:saved.metadata?.partialFill==='true', failureReason:saved.metadata?.failureReason})
        }

        if (saved.status !== 'submitted' || saved.metadata?.broadcastClaim !== broadcastClaim) {
          return res.json({ok:true, ...(await d.reconcile(saved))})
        }
        await d.broadcast(saved, raw, hash, q)
        return res.json({ok: true, ...(await d.reconcile(await d.find(ownerId, key, actionName) || saved))})
      }

      return res.json({ok: true, ...(await d.reconcile(existing))})
    } catch (reason) {
      const e = reason as Error & {status?: number}
      return res.status(e.status || 503).json({ok: false, error: e.status ? e.message : 'Could not verify this prediction order. Try again shortly.'})
    }
  }
}

export default createWorldOrderHandler()
