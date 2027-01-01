import {pocketPolygonAccess} from './polygon-access.js'
import {bridgeQuoteErrorFields} from './bridge-quote-error.js'
import {listDirectCctpPending,acknowledgeDirectCctpDelivery} from './direct-cctp-reservation.js'
import {listSolanaCctpPending,acknowledgeSolanaCctpDelivery} from './solana-cctp-reservation.js'
import {quoteCircleEvmBridge} from '../circle-solana-email.js'
import {quotePocketSolanaCctpReimbursement} from './solana-cctp-relay.js'
import { resolvePocketFundingPayment } from './payment-funding.js'
import { bridgeCompletionClaim,verifyPocketBridgeRecord } from './bridge-proof.js'
import type { Request, Response } from 'express'
import { circleLinkKey, readCircleLink } from '../privy-circle-link.js'
import { verifiedPrivyUser, type VerifiedLinkUser } from '../privy-circle-link.js'
import { formatUsdcUnits, parseUsdcAmount, readCctpForwardQuote, solanaRecipient, type PocketBridgeNetwork } from './cctp.js'
import { isCircleBridgeComplete, readCircleBridgeStatus } from './circle-bridge-status.js'
import { appendPocketMoneyLedgerEvent } from './money-ledger.js'
import { listCirclePocketActions, recordCirclePocketAction } from '../circle-pocket-action-journal.js'

type Dependencies = {
  evmQuote: typeof quoteCircleEvmBridge
  resolveFunding: typeof resolvePocketFundingPayment
  verifyRecord: typeof verifyPocketBridgeRecord
  verifyUser(req: Request): Promise<VerifiedLinkUser>
  readLink(key: string): ReturnType<typeof readCircleLink>
  solanaQuote: typeof quotePocketSolanaCctpReimbursement
  quote: typeof readCctpForwardQuote
  readSolanaRecipient: typeof solanaRecipient
  listActions: typeof listCirclePocketActions
  record: typeof recordCirclePocketAction
  fetcher: typeof fetch
  appendLedger: typeof appendPocketMoneyLedgerEvent
}

function network(value: unknown): PocketBridgeNetwork {
  if (value === 'base' || value === 'arbitrum' || value === 'arc' || value === 'solana' || value === 'ethereum' || value === 'polygon') return value
  throw Object.assign(new Error('Choose a supported Pocket network.'), { status: 400 })
}

export function createPocketBridgeHandler(overrides: Partial<Dependencies> = {}) {
  const dependencies: Dependencies = { evmQuote:quoteCircleEvmBridge, solanaQuote:quotePocketSolanaCctpReimbursement, resolveFunding: resolvePocketFundingPayment, verifyRecord: verifyPocketBridgeRecord, verifyUser: verifiedPrivyUser, readLink: readCircleLink, quote: readCctpForwardQuote, readSolanaRecipient: solanaRecipient, listActions: listCirclePocketActions, record: recordCirclePocketAction, fetcher: fetch, appendLedger: appendPocketMoneyLedgerEvent, ...overrides }
  return async function pocketBridgeHandler(req: Request, res: Response) {
    if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ ok: false, error: { code: 'VALIDATION_FAILED', message: 'Method not allowed.', retryable: false } })
    try {
      const identity = await dependencies.verifyUser(req)
      if (req.body?.asset && req.body.asset !== 'USDC') throw Object.assign(new Error('This route supports USDC only. Use the stablecoin bridge for USDT.'), { status: 400 })
      const action = String(req.method === 'GET' ? req.query.action ?? 'status' : req.body?.action ?? 'quote')
      if (action === 'pending' && req.method === 'GET') {
        const actions = await dependencies.listActions(identity.userId, 500, 'wallet.bridge', true)
        return res.json({ ok: true, pending: [...await listDirectCctpPending(identity.userId),...await listSolanaCctpPending(identity.userId),...actions.filter(item => item.ownerId === identity.userId && item.action === 'wallet.bridge' && !item.metadata?.fundingParent && (item.status === 'started' || item.status === 'submitted')).map(item => ({
          id: item.id, source: item.metadata?.source, destination: item.metadata?.destination,
          amount: item.metadata?.amount, txHash: item.metadata?.txHash, createdAt: item.createdAt, ...(item.metadata?.purpose==='cash'?{purpose:'cash'}:{}),
        }))] })
      }
      if (action === 'status') {
        const source = network(req.query.source)
        const txHash = String(req.query.txHash ?? '').trim()
        if (!txHash || txHash.length > 128) throw Object.assign(new Error('A valid source transaction is required.'), { status: 400 })
        const bridge = await readCircleBridgeStatus(source, txHash, dependencies.fetcher)
        if(isCircleBridgeComplete(bridge.status)){
          const {destination,amount}=bridgeCompletionClaim(bridge.message)
          const [from,to]=await Promise.all([dependencies.readLink(circleLinkKey(identity.userId,source,'payment')),dependencies.readLink(circleLinkKey(identity.userId,destination,'payment'))])
          if(!from||!to)throw Object.assign(Error('Link both Pocket wallets before confirming a bridge.'),{status:403})
          await dependencies.verifyRecord({source,destination,amount,txHash,sourceAddress:from.circleWalletAddress,destinationAddress:to.circleWalletAddress,destinationTxHash:bridge.destinationTxHash||''},dependencies.fetcher)
        }
        return res.json({
          ok: true,
          status: bridge.status,
          sourceConfirmed: bridge.sourceConfirmed,
          destinationTxHash: bridge.destinationTxHash,
        })
      }
      if (action === 'record') {
        const source = network(req.body?.source)
        const destination = network(req.body?.destination)
        const purpose=req.body?.purpose
        const gatewayFunding=req.body?.gatewayFunding===true&&(source==='base'||source==='solana'||source==='polygon')&&destination==='arc'&&!purpose&&!req.body?.funding
        if(purpose!==undefined&&(purpose!=='cash'||destination!=='base'||req.body?.funding))throw Object.assign(new Error('Invalid Cash funding reference.'),{status:400})
        const amount = String(req.body?.amount ?? '').trim()
        parseUsdcAmount(amount)
        const txHash = String(req.body?.txHash ?? '').trim()
        if (!txHash || txHash.length > 128) throw Object.assign(new Error('A valid source transaction is required.'), { status: 400 })
        const requestedComplete = req.body?.status === 'completed'
        let complete = false
        let destinationTxHash = ''
        if (requestedComplete) {
          const provider = await readCircleBridgeStatus(source, txHash, dependencies.fetcher)
          complete = isCircleBridgeComplete(provider.status)
          destinationTxHash = provider.destinationTxHash || ''
          if (!complete) throw Object.assign(new Error('Circle has not confirmed this bridge yet.'), { status: 409 })
        }
        const [sourceLink, destinationLink] = await Promise.all([
          dependencies.readLink(circleLinkKey(identity.userId, source, 'payment')),
          dependencies.readLink(circleLinkKey(identity.userId, destination, 'payment')),
        ])
        if (!sourceLink || !destinationLink) throw Object.assign(new Error('Link both Pocket wallets before recording a bridge.'), { status: 403 })
        await dependencies.verifyRecord({ source, destination, sourceAddress: sourceLink.circleWalletAddress, destinationAddress: destinationLink.circleWalletAddress, amount, txHash, ...(complete?{destinationTxHash}:{}) }, dependencies.fetcher)
        const funding = await dependencies.resolveFunding(identity.userId, req.body?.funding)
        const record = await dependencies.record({
          ownerId: identity.userId,
          idempotencyKey: `pocket:bridge:${source}:${txHash}`,
          action: 'wallet.bridge',
          status: complete ? 'completed' : 'submitted',
          resourceId: txHash,
          metadata: { ...(gatewayFunding?{gatewayFunding:'true'}:{}), ...(purpose==='cash'?{purpose:'cash'}:{}), ...(funding ? {fundingParent:funding.key,fundingPayment:JSON.stringify(funding.payment)} : {}), source, destination, amount, paymentState: complete ? 'confirmed' : 'submitted', txHash, ...(destinationTxHash ? { destinationTxHash } : {}) },
        })
        await dependencies.appendLedger({
          eventKey: `wallet-bridge:${record.id}:${record.status}:${record.updatedAt}`,
          ownerId: identity.userId,
          executionId: record.id,
          rail: 'wallet_bridge',
          state: record.status,
          asset: 'USDC',
          amount,
          sourceNetwork: source,
          settlementNetwork: destination,
          resourceId: record.id,
          transactionHash: txHash,
          metadata: { source, destination, paymentState: record.status === 'completed' ? 'confirmed' : 'submitted' },
          recordedAt: record.updatedAt,
        })
        if(complete)await acknowledgeDirectCctpDelivery(identity.userId,source,txHash)
        if(complete)await acknowledgeSolanaCctpDelivery(identity.userId,source,txHash)
        return res.json({ ok: true, id: record.id })
      }
      if (action !== 'quote') throw Object.assign(new Error('Unsupported bridge action.'), { status: 400 })
      const source = network(req.body?.source)
      const destination = network(req.body?.destination)
      const purpose=req.body?.purpose
      if(purpose!==undefined&&(purpose!=='cash'||destination!=='base'||req.body?.funding))throw Object.assign(new Error('Invalid Cash funding reference.'),{status:400})
      if((source==='polygon'||destination==='polygon')&&!await pocketPolygonAccess(identity.userId,dependencies.readLink))return res.status(409).json({ok:false,error:'Choose an active network.'})
      const transferUnits = parseUsdcAmount(String(req.body?.amount ?? ''))
      const [sourceLink, destinationLink] = await Promise.all([
        dependencies.readLink(circleLinkKey(identity.userId, source, 'payment')),
        dependencies.readLink(circleLinkKey(identity.userId, destination, 'payment')),
      ])
      if (!sourceLink) throw Object.assign(new Error(`Open your ${source} wallet before bridging.`), { status: 409 })
      if (!destinationLink) throw Object.assign(new Error(`Open your ${destination} wallet before bridging.`), { status: 409 })
      if(source==='solana'){
        if(destination==='solana')throw Object.assign(Error('Choose a different destination.'),{status:400})
        const q=await dependencies.solanaQuote(sourceLink.circleWalletAddress,{...(purpose==='cash'?{purpose:'cash' as const}:{}),destination,destinationAddress:destinationLink.circleWalletAddress,amount:formatUsdcUnits(transferUnits)})
        const fee=BigInt(q.networkFeeUnits)+BigInt(q.providerFeeUnits)
        return res.json({ok:true,quote:{source,destination,amount:q.amount,receive:q.amount,fee:formatUsdcUnits(fee),total:formatUsdcUnits(transferUnits+fee),destinationAddress:q.destinationAddress,expiresAt:q.expiresAt,quoteToken:q.quoteToken}})
      }
      const quote=await dependencies.evmQuote({ownerId:identity.userId,userToken:String(req.body?.circleUserToken||''),walletId:sourceLink.circleWalletId,walletAddress:sourceLink.circleWalletAddress,chain:source,destination,destinationAddress:destinationLink.circleWalletAddress,amountUnits:transferUnits.toString()})
      return res.json({ok:true,quote})
    } catch (reason) {
      const status = Number((reason as { status?: number }).status) || 503
      return res.status(status).json({ ok: false, ...(req.body?.action==='quote'?bridgeQuoteErrorFields(reason):{}), error: { code: status === 401 ? 'AUTH_REQUIRED' : status < 500 ? 'VALIDATION_FAILED' : 'PROVIDER_UNAVAILABLE', message: reason instanceof Error ? reason.message : 'Bridge request failed.', retryable: status >= 500 } })
    }
  }
}

export default createPocketBridgeHandler()
