import { formatUnits, parseUnits } from 'viem'
import {arcGiftActivity,mergeArcGiftActivity} from './gifts/arc-activity.js'
import {readMarketEvents,mergeMarketEvents} from './polymarket-activity.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {yearContract} from './year-contract.js'
import {readPocketMarketplaceActivity} from './marketplace-activity.js'
import {merchantFeeTotal} from '../../src/lib/merchantPaymentFees.js'
import {readCrossBridgeActivity} from './cross-bridge-activity.js'
import {readPocketCheckoutActivity} from './checkout-activity.js'
import {readBscWalletActivity} from './bsc-wallet-activity.js'
import {bscSwapActivity} from '../../src/pocket/lib/pocketBscActivity.js'
import { nativeHistoryNetworks, readPocketNativeHistory } from './native-wallet-activity.js'
import {cashConversionActivity} from '../../src/pocket/lib/pocketCashConversion.js'
import {readPocketEarnNoticeActivity} from './xstocks-notifications-store.js'
import {giftActivityRow} from './gifts/receipts.js'
import { collapsePocketAssetMoves } from '../../src/pocket/lib/pocketAssetMoveActivity.js'
import { groupPocketPaymentFunding } from '../../src/pocket/lib/pocketPaymentFunding.js'
import { mergePocketActivityRows } from '../../src/pocket/lib/pocketActivitySnapshot.js'
import { readPocketEsimActivity } from './esim-checkout.js'
import {readXPayConversionHashes} from './xpay-bank-store.js'
import { isIncomingPosPayment, personalPocketActivity } from '../../src/pocket/lib/pocketPurchaseKind.js'
import { createDurablePocketActivityHandler } from './activity-feed.js'
import type { Request, Response } from 'express'
import { listNgPosHistoryForOwner, listNgPosResourcesForOwner } from '../ng-pos.js'
import {
  verifiedPrivyUser,
  type VerifiedLinkUser,
} from '../privy-circle-link.js'
import {
  isPocketActivityRow,
  type PocketActivityRow,
  type PocketErrorCode,
} from '../../src/pocket/lib/pocketSchemas.js'
import { readPocketPurchaseWalletAddresses, readPocketWalletChainActivity } from './wallet-chain-activity.js'
import { createPocketBillsStore, PocketBillsStoreError, type PocketBillsIntent } from './bills-store.js'
import { readVtpassPhase0Config } from '../vtpass-config.js'
import { listRegisteredPaymentsForEventIds, listRegisteredPosPurchases, paymentReceiptId } from '../event-registry.js'
import { pocketPaylinkRepository, type PocketCollectionLink } from './paylink-store.js'
import {markCashWithdrawals} from './gateway-cash-notification.js'
import {cashSendHistory} from './gateway-send-history.js'
import {withBankFundingSource} from './gateway-bank-history.js'
import { paymentExecutionRepository, type PaymentExecutionIntent } from './payment-execution-intents.js'
import { listCirclePocketActions, type CirclePocketActionRecord } from '../circle-pocket-action-journal.js'

type PocketPosResource = {
  merchant_id: string
  display_name: string
  source?: string
  bank_name?: string
  bank_last4?: string
  created_at?: string
}

type PocketActivityHandlerDependencies = {
  verifyUser(req: Request): Promise<VerifiedLinkUser>
  readHistory(ownerId: string, options?: PocketActivityReadOptions): Promise<{ payments: unknown[]; merchants?: PocketPosResource[] }>
  readWalletHistory?(ownerId: string, options?: PocketActivityReadOptions): Promise<unknown[]>
  readBills?(ownerId: string, options?: PocketActivityReadOptions): Promise<PocketBillsIntent[]>
  readBillsRefundPolicy?(): { enabled: boolean; treasuryAddress: string }
  readCollections?(ownerId: string, options?: PocketActivityReadOptions): Promise<PocketCollectionLink[]>
  readCollectionPayments?(eventIds: string[], options?: PocketActivityReadOptions): Promise<unknown[]>
  readPosPurchases?(walletAddresses: string[], options?: PocketActivityReadOptions): Promise<unknown[]>
  readExternalPayments?(walletAddresses: string[], options?: PocketActivityReadOptions): Promise<PaymentExecutionIntent[]>
  readClosedBankPayouts?(ownerId: string, options?: PocketActivityReadOptions): Promise<PaymentExecutionIntent[]>
  readWalletAddresses?(ownerId: string, options?: PocketActivityReadOptions): Promise<string[]>
  readActions?(ownerId: string, options?: PocketActivityReadOptions): Promise<CirclePocketActionRecord[]>
  readCrossBridges?(ownerId: string): Promise<PocketActivityRow[]>
}

type PocketActivityReadOptions = { recent: boolean; limit: number }

function displayTokenUnits(value: string | undefined, decimals = 6): string | undefined {
  if (!value || value.length > 80 || !/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return undefined
  const units = BigInt(value)
  const scale = 10n ** BigInt(decimals)
  const whole = (units / scale).toString()
  const fraction = (units % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? whole + '.' + fraction : whole
}

const predictionAssetNames: Record<string, string> = {BTC:'Bitcoin', ETH:'Ethereum', SOL:'Solana', NVDA:'NVIDIA',ZEC:'Zcash',ANT:'Anthropic',HYPE:'Hyperliquid', XRP:'XRP'}
function predictionDurationLabel(series?:string, ticker?:string) {
  const duration = /(\d+)(M|H)(?:$|[-_])/i.exec(series || '') || /(\d+)(M|H)(?:$|[-_])/i.exec(ticker || '')
  if (!duration) return ''
  const minutes = Number(duration[1]) * (duration[2].toUpperCase() === 'H' ? 60 : 1)
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 24 * 60) return ''
  return minutes % 60 === 0 ? `${minutes / 60} hr` : `${minutes} min`
}

function bridgeActivityRow(record: CirclePocketActionRecord): PocketActivityRow | undefined {
  if(record.action==='wallet.bsc-bridge'&&record.metadata?.approvalCancelled==='true'&&!record.metadata.txHash)return undefined
  const unsuccessfulCashApproval=record.action==='wallet.native-swap'&&record.metadata?.purpose==='cash'&&record.status==='not_submitted'&&record.metadata.approvalOutcome!=='cancelled'&&!record.metadata.txHash
  if (['cancelled', 'not_submitted'].includes(record.status) && !record.metadata?.txHash&&!unsuccessfulCashApproval) return undefined
  if(record.action==='wallet.bsc-swap'&&record.metadata){const m=record.metadata;return bscSwapActivity({id:m.operationId,wallet:m.walletAddress,from:m.from,to:m.to,amount:m.amount,amountOut:m.amountOut,fee:m.feeEstimated==='false'?m.fee:undefined,feeAsset:m.feeAsset,txHash:m.txHash,status:record.status,createdAt:record.createdAt,updatedAt:record.updatedAt})}
  if(record.action==='wallet.cash-conversion'&&record.metadata){const m=record.metadata;return cashConversionActivity({id:record.idempotencyKey.replace(/^pocket:cash-conversion:/,''),wallet:m.walletAddress,amount:m.amount,amountOut:m.amountOut,fee:m.feeAmount,txHash:m.txHash,status:record.status,createdAt:record.createdAt,updatedAt:record.updatedAt})}
  if(record.action==='wallet.bsc-send'&&record.metadata){const m=record.metadata;return {eventId:'pocket-bsc-send:'+m.operationId,txHash:m.txHash||'',chain:'bsc',payer:m.walletAddress,recipient:m.recipientAddress,amount:m.amount,feeAmount:m.fee,assetSymbol:m.assetSymbol,memo:'Sent',ts:record.createdAt,source:'wallet-withdrawal',settlementType:'wallet_transfer',direction:'out',paycrestStatus:record.status==='completed'?'confirmed':record.status==='failed'?'failed':'processing',activityLabel:'Sent '+m.assetSymbol}}
  if(record.action==='wallet.native-send'&&record.metadata)return {eventId:'pocket-native-send:'+record.id,txHash:record.metadata.txHash||'',chain:record.metadata.network,payer:record.metadata.walletAddress,recipient:record.metadata.recipient,amount:record.metadata.amount,feeAmount:record.metadata.feeAmount,feeAsset:record.metadata.feeAsset||record.metadata.assetSymbol,assetSymbol:record.metadata.assetSymbol,memo:'Sent',ts:record.createdAt,source:'wallet-withdrawal',settlementType:'wallet_transfer',direction:'out',paycrestStatus:record.status==='completed'?'confirmed':record.status==='failed'?'failed':'processing',activityLabel:'Sent '+record.metadata.assetSymbol}
  if(record.action==='wallet.native-swap'&&record.metadata){
    const m=record.metadata
    // A Circle challenge without a signed transaction is a draft, not a conversion.
    if(['started','submitted'].includes(record.status)&&!m.txHash&&!m.signedTransaction)return undefined
    return {...(record.status==='completed'&&m.amountOut&&m.toAsset?{receivedAmount:m.amountOut,destinationAsset:m.toAsset}:{}),eventId:'pocket-native-swap:'+record.id,txHash:m.txHash||'',chain:m.network,payer:m.walletAddress,memo:m.assetSymbol+' to '+m.toAsset,amount:m.amount,assetSymbol:m.assetSymbol,ts:record.createdAt,statusUpdatedAt:record.updatedAt,source:'wallet-swap',contextLabel:m.amount+' '+m.assetSymbol+' to '+(m.amountOut?m.amountOut+' ':'')+m.toAsset,settlementType:'wallet_swap',paycrestStatus:['started','submitted'].includes(record.status)?'processing':record.status,activityLabel:'Token swap',...(unsuccessfulCashApproval?{paycrestStatus:'failed'}:{}),...(m.purpose==='cash'&&m.network==='base'&&m.toAsset==='USDC'?{cashFunding:true,activityLabel:'Cash funding',destination:'Cash balance'}:{}),direction:'out'}
  }
  if(record.action==='wallet.world-order'&&record.metadata){
    const m=record.metadata
    // A Circle challenge without a signed transaction is a draft, not a trade.
    if(['started','submitted'].includes(record.status)&&!m.txHash&&!m.signedTransaction)return undefined
    const contract=yearContract(m.ticker)
    const sideLabel=contract?(m.side==='up'?'Yes':'No'):m.side==='up'?'Up':'Down'
    const selling=m.direction==='sell'
    const assetCode=/^WX(ANT|NVDA|ZEC|BTC|ETH|SOL|HYPE|XRP)/.exec(m.ticker||'')?.[1]
    const marketName=contract?contract.label:assetCode?predictionAssetNames[assetCode]:'Market'
    const marketDuration=predictionDurationLabel(m.series,m.ticker)
    const marketLabel=marketName+' '+sideLabel+(marketDuration?' · '+marketDuration:'')
    const buyPartial=record.status==='completed'&&!selling&&m.partialFill==='true'&&Boolean(m.filledInputUnits)
    const amount=displayTokenUnits(selling?(m.filledInputUnits||m.amount):(buyPartial?m.filledInputUnits:m.amount))
    if(!amount)return undefined
    const requestedAmount=buyPartial?displayTokenUnits(m.amount):undefined
    const receivedAmount=displayTokenUnits(selling?m.amountOut:(m.amountOut||m.outcomeUnits))
    const feeAmount=record.status==='failed'&&m.actualFeeLamports?displayTokenUnits(m.actualFeeLamports,9):undefined
    return {eventId:'pocket-world-order:'+record.id,txHash:m.txHash||'',chain:'solana',payer:m.walletAddress,memo:(selling?'Position sold · ':'')+marketLabel,amount,...(requestedAmount?{requestedAmount}:{}),assetSymbol:selling?marketName+' '+sideLabel:m.assetSymbol==='CASH'?'CASH':'USDC',predictionTicker:m.ticker,predictionSide:m.side==='up'?'up':'down',...(m.failureReason?{failureReason:m.failureReason}:{}),...(feeAmount?{feeAmount,feeAsset:'SOL'}:{}),...(record.status==='completed'&&selling&&receivedAmount?{receivedAmount,destinationAsset:'CASH'}:{}),...(record.status==='completed'&&!selling&&receivedAmount?{receivedAmount,destinationAsset:marketName+' '+sideLabel}:{}),ts:record.createdAt,statusUpdatedAt:record.updatedAt,source:'prediction-order',contextLabel:marketLabel,settlementType:'prediction_order',paycrestStatus:['started','submitted'].includes(record.status)?'processing':record.status,activityLabel:selling?'Prediction sale':'Prediction placed',direction:'out',destination:selling?'Pocket CASH':'World'}
  }
  if(record.action==='wallet.world-cash-withdrawal'&&record.metadata){
    const m=record.metadata
    if(['started','submitted'].includes(record.status)&&!m.txHash&&!m.signedTransaction)return undefined
    const amount=displayTokenUnits(m.amount)
    if(!amount)return undefined
    const receivedAmount=record.status==='completed'?displayTokenUnits(m.amountOut):undefined
    if(m.cashFlow==='deposit')return {eventId:'pocket-world-cash-deposit:'+record.id,txHash:m.txHash||'',chain:'solana',payer:m.walletAddress,memo:'World cash deposit',amount,assetSymbol:'USDC',...(receivedAmount?{receivedAmount,destinationAsset:'CASH'}:{}),feeAmount:m.feeLamports?String(Number(m.feeLamports)/1e9):undefined,feeAsset:'SOL',ts:record.createdAt,statusUpdatedAt:record.updatedAt,source:'wallet-withdrawal',contextLabel:'World cash deposit',settlementType:'wallet_transfer',paycrestStatus:['started','submitted'].includes(record.status)?'processing':record.status,activityLabel:'World cash deposit',direction:'out',destination:'World balance'}
    return {eventId:'pocket-world-cash-withdrawal:'+record.id,txHash:m.txHash||'',chain:'solana',payer:m.walletAddress,memo:'Cash withdrawal',amount,assetSymbol:'CASH',...(receivedAmount?{receivedAmount,destinationAsset:'USDC'}:{}),feeAmount:m.feeLamports?String(Number(m.feeLamports)/1e9):undefined,feeAsset:'SOL',ts:record.createdAt,statusUpdatedAt:record.updatedAt,source:'wallet-withdrawal',contextLabel:'Prediction cash withdrawal',settlementType:'wallet_withdrawal',paycrestStatus:['started','submitted'].includes(record.status)?'processing':record.status,activityLabel:'Prediction cash withdrawal',direction:'out',destination:'Pocket Solana wallet'}
  }
  if(record.action.startsWith('gift.'))return giftActivityRow(record)
  if (record.action === 'wallet.swap' && record.metadata) return {
    ...(record.status==='completed'&&record.metadata.amountOut&&record.metadata.tokenOut?{receivedAmount:record.metadata.amountOut,destinationAsset:record.metadata.tokenOut}:{}),
    eventId: 'pocket-swap:' + record.id, txHash: record.metadata.txHash || '', chain: 'arc', payer: record.metadata.walletAddress || 'Pocket wallet',
    memo: record.metadata.tokenIn + ' to ' + record.metadata.tokenOut, amount: record.metadata.amount || '0', assetSymbol: record.metadata.tokenIn || 'USDC', providerReference: record.resourceId || record.idempotencyKey.replace(/^pocket:arc-swap:/,''), ts: record.createdAt,
    statusUpdatedAt: record.updatedAt, source: 'wallet-swap', contextLabel: record.metadata.amount + ' ' + record.metadata.tokenIn + ' → ' + record.metadata.amountOut + ' ' + record.metadata.tokenOut,
    settlementType: 'wallet_swap', paycrestStatus: record.status === 'started' || record.status === 'submitted' ? 'processing' : record.status, activityLabel: 'Token swap', direction: 'out', destination: 'Arc wallet',
  }
  if (!['wallet.bridge','wallet.usdt-bridge','wallet.xlayer-bridge','wallet.bsc-bridge'].includes(record.action) || !record.metadata) return undefined
  const source = record.metadata.source || 'USDC'
  const destination = record.metadata.destination || 'destination'
  return {
    ...(record.metadata.fundingParent && record.metadata.fundingPayment ? {fundingParent:record.metadata.fundingParent,fundingPayment:JSON.parse(record.metadata.fundingPayment) as PocketActivityRow} : {}),
    ...(record.metadata.purpose==='cash'&&destination==='base'?{cashFunding:true,...(record.metadata.cashReceivedAmount?{cashReceivedAmount:record.metadata.cashReceivedAmount}:record.action==='wallet.bridge'?{cashReceivedAmount:record.metadata.amount}:{})}:{}),
    eventId: `pocket-bridge:${record.id}`,
    txHash: record.metadata.txHash || '',
    chain: source,
    payer: 'Pocket wallet',
    memo: `${source} to ${destination}`,
    amount: record.metadata.amount || '0',
    ts: record.createdAt,
    statusUpdatedAt: record.updatedAt, source: 'wallet-bridge',
    merchantId: record.id,
    contextLabel: `${source} to ${destination}`,
    settlementType: 'wallet_bridge',
    paycrestStatus: record.metadata.paymentState === 'refunded' ? 'refunded' : record.status === 'completed' ? 'completed' : record.status === 'failed' ? 'failed' : 'processing',
    activityLabel: record.metadata.gatewayFunding==='true'&&(source==='base'||source==='solana'||source==='polygon')&&destination==='arc'?'Cash top-up':record.metadata.purpose==='cash'&&destination==='base'?'Cash funding':record.action === 'wallet.usdt-bridge' || record.metadata.assetSymbol === 'USDT' ? 'USDT bridge' : 'USDC bridge',
    assetSymbol: record.action === 'wallet.usdt-bridge' || record.metadata.assetSymbol === 'USDT' ? 'USDT' : 'USDC',
    destinationTxHash: record.metadata.destinationTxHash,
    ...(record.metadata.paymentState==='refunded'?{refundAsset:(record.metadata.refundAsset||record.metadata.assetSymbol||(record.action==='wallet.usdt-bridge'?'USDT':'USDC'))==='USDT'?'USDT' as const:'USDC' as const,refundAmount:record.metadata.refundAmount,refundNetwork:record.metadata.refundNetwork,refundTxHash:record.metadata.refundTxHash||record.metadata.destinationTxHash}:{}),
    direction: 'out',
    recipient: destination,
    destination,
    providerReference: record.resourceId || (['wallet.usdt-bridge','wallet.xlayer-bridge','wallet.bsc-bridge'].includes(record.action)?record.idempotencyKey.replace(/^pocket:(?:usdt|xlayer|bsc-inbound|bsc-outbound)-bridge:/,''):record.metadata.txHash),
  }
}

function externalPaymentActivityRow(intent: PaymentExecutionIntent): PocketActivityRow | undefined {
  if (!intent.transactionHash || !['submitted', 'processing', 'completed', 'needs_review'].includes(intent.state)) return undefined
  const merchant = intent.metadata.merchantName || intent.metadata.partnerId || 'Web checkout'
  const funding = intent.kind === 'service_funding'
  return {
    eventId: intent.metadata.receiptId || intent.resourceId || intent.id,
    txHash: intent.transactionHash,
    chain: intent.sourceNetwork || 'base',
    payer: intent.metadata.payerWallet || 'Pocket wallet',
    memo: intent.metadata.memo || intent.metadata.title || merchant,
    amount: intent.amount,
    ts: intent.updatedAt,
    source: 'purchase',
    merchantId: intent.resourceId || intent.id,
    contextLabel: intent.metadata.title || (funding ? 'Service funding' : 'Web payment'),
    settlementType: funding ? 'service_funding' : 'hosted_checkout',
    paycrestStatus: intent.state === 'completed' ? 'completed' : intent.state === 'needs_review' ? 'needs review' : funding ? 'bridging' : 'processing',
    activityLabel: funding ? `${merchant} funding` : `${merchant} payment`,
    direction: 'out',
    recipient: merchant,
    destination: intent.metadata.provider || merchant,
    providerReference: intent.providerReference || intent.metadata.fundingRequestId || intent.resourceId,
    ...(intent.metadata.receiptId ? { receiptId: intent.metadata.receiptId } : {}),
    ...(intent.metadata.receiptUrl ? { receiptUrl: intent.metadata.receiptUrl } : {}),
  }
}

function closedBankPayoutActivityRow(intent: PaymentExecutionIntent): PocketActivityRow | undefined {
  const reverted = intent.state === 'failed' && intent.failureCode === 'PROVIDER_REFUNDED'
  const expiredAfterDebit = intent.state === 'expired' && Boolean(intent.transactionHash)
  if (intent.kind !== 'bank_payout' || !intent.transactionHash || (!reverted && !expiredAfterDebit)) return undefined
  const bank = intent.metadata.bankName || 'Bank account'
  const last4 = intent.metadata.bankLast4 ? ` ****${intent.metadata.bankLast4}` : ''
  return {
    eventId: `pocket-bank-payout:${intent.id}`,
    txHash: intent.transactionHash,
    chain: 'base',
    payer: 'Pocket wallet',
    memo: intent.metadata.memo || 'Direct bank payout',
    amount: intent.amount,
    assetSymbol: intent.asset,
    ts: intent.updatedAt,
    source: 'bank-withdraw',
    merchantId: intent.resourceId || intent.id,
    contextLabel: `${bank}${last4}`,
    settlementType: 'instant_fiat',
    amountNgn: intent.metadata.amountNgn,
    fiatCurrency: intent.metadata.fiatCurrency === 'TZS' ? 'TZS' : intent.metadata.fiatCurrency === 'UGX' ? 'UGX' : intent.metadata.fiatCurrency === 'KES' ? 'KES' : 'NGN',
    paycrestStatus: reverted ? 'reversed' : 'pending',
    activityLabel: reverted ? 'Reversed payment' : 'Payment pending',
    direction: 'out',
    recipient: intent.metadata.accountName || bank,
    destination: `${bank}${last4}`,
    bankName: intent.metadata.bankName,
    bankLast4: intent.metadata.bankLast4,
    accountName: intent.metadata.accountName,
    bankOrderId: intent.providerReference,
    providerReference: intent.providerReference || intent.resourceId || intent.id,
    supportReference: intent.providerReference || intent.resourceId || intent.id,
  }
}

export function billActivityRow(intent: PocketBillsIntent, refundPolicy: { enabled: boolean; treasuryAddress: string }): PocketActivityRow | undefined {
  if (!intent.txHash && !intent.submittedTxHash) return undefined
  // The quoted debit already includes the platform fee. Gateway reports its fee separately.
  const addCashFee = (value: string) => formatUnits(parseUnits(value, 6) + parseUnits(intent.cashFeeUsdc || '0', 6), 6)
  const sandboxTest = intent.providerEnvironment === 'sandbox'
  const refundEligible = refundPolicy.enabled
    && Boolean(refundPolicy.treasuryAddress)
    && intent.treasuryAddress.toLowerCase() === refundPolicy.treasuryAddress.toLowerCase()
  const refundAction = refundEligible && intent.state === 'refund_eligible'
    ? 'claim' as const
    : refundEligible && (intent.state === 'needs_review' || intent.state === 'refunding' || intent.state === 'refund_submitted')
      ? 'check' as const
      : undefined
  const status = intent.state === 'delivered'
    ? sandboxTest ? 'test complete' : 'delivered'
    : intent.state === 'refunded'
      ? 'refunded'
      : intent.state === 'refund_eligible'
        ? 'refund available'
        : intent.state === 'provider_failed_unverified'
          ? 'verification pending'
          : intent.state === 'refund_pending'
            ? 'refund pending'
        : intent.state === 'refunding' || intent.state === 'refund_submitted'
          ? 'refunding'
        : intent.state === 'needs_review'
          ? 'needs review'
          : ['quoted', 'awaiting_payment', 'payment_confirmed', 'pending', 'vending'].includes(intent.state)
            ? 'processing'
            : 'failed'
  const supportReference = [intent.providerCode ? `VTpass ${intent.providerCode}` : '', intent.requestId]
    .filter(Boolean)
    .join(' · ')
  return {
    eventId: `pocket-bill:${intent.id}`,
    txHash: intent.txHash || intent.submittedTxHash || '',
    chain: intent.network,
    payer: 'Circle Pocket',
    memo: intent.serviceName,
    amount: intent.serviceCash ? addCashFee(intent.amountUsdc) : intent.paymentAmountUsdc || intent.amountUsdc,
    ...(intent.serviceCash ? { assetSymbol: 'USD', feeAmount: addCashFee(intent.platformFeeUsdc || '0') }
      : { ...(intent.platformFeeUsdc ? { feeAmount: intent.platformFeeUsdc } : {}),
          ...(intent.asset === 'USDT' ? { assetSymbol: 'USDT' } : {}) }),
    ts: intent.updatedAt,
    source: 'bills',
    statusUpdatedAt: intent.statusUpdatedAt || intent.refundConfirmedAt || intent.providerAttemptedAt || intent.createdAt,
    merchantId: intent.id,
    contextLabel: `${intent.serviceName} · ${intent.phone.slice(0, 4)}***${intent.phone.slice(-4)}`,
    settlementType: 'bill_payment',
    amountNgn: intent.international?.deliveryAmount || intent.amountNgn,
    fiatCurrency:intent.international?.deliveryCurrency || 'NGN',
    paycrestStatus: status,
    activityLabel: `${intent.category === 'tv' ? 'TV' : intent.category === 'electricity' ? 'Electricity' : intent.category === 'data' ? 'Data' : 'Airtime'}${sandboxTest ? ' sandbox test' : ''}`,
    direction: 'out',
    recipient: intent.serviceName,
    destination: intent.phone,
    billCategory: intent.category,
    billProvider: intent.serviceName,
    billTarget: intent.phone,
    billReference: intent.requestId,
    ...(intent.providerTransactionId ? { providerReference: intent.providerTransactionId } : {}),
    ...(supportReference ? { supportReference } : {}),
    ...(intent.category === 'electricity' && intent.variationCode === 'prepaid' && intent.state === 'delivered' && intent.purchasedCode
      ? { billToken: intent.purchasedCode }
      : {}),
    ...(refundAction ? { refundAction } : {}),
    ...(intent.serviceCash && ['refund_eligible','refund_submitted','refunding','refunded'].includes(intent.state)
      ? { refundAmount: intent.amountUsdc } : {}),
    ...(intent.refundTxHash ? { refundTxHash: intent.refundTxHash } : {}),
  }
}


function sanitizedActivityRow(value: unknown): PocketActivityRow {
  if (!isPocketActivityRow(value)) {
    throw Object.assign(new Error('Stored Circle Pocket activity row was invalid.'), { status: 500 })
  }
  return {
    ...(value.merchantNetAmount?{merchantNetAmount:value.merchantNetAmount}:{}),
    ...(value.merchantFees?{merchantFees:value.merchantFees}:{}),
    ...(value.payerFees?{payerFees:value.payerFees}:{}),
    ...(value.marketplaceDebitAmount?{marketplaceDebitAmount:value.marketplaceDebitAmount}:{}),
    ...(value.marketplaceBankFees?{marketplaceBankFees:value.marketplaceBankFees}:{}),
    eventId: value.eventId,
    txHash: value.txHash,
    chain: value.chain,
    payer: value.payer,
    memo: value.memo,
    amount: value.amount,
    ...(value.assetSymbol !== undefined ? {assetSymbol:value.assetSymbol} : {}),
    ...(value.destinationAsset !== undefined ? {destinationAsset:value.destinationAsset} : {}),
    ...(value.receivedAmount !== undefined ? {receivedAmount:value.receivedAmount} : {}),
    ...(value.destinationTxHash !== undefined ? {destinationTxHash:value.destinationTxHash} : {}),
    ...(value.refundAsset !== undefined ? {refundAsset:value.refundAsset} : {}),
    ...(value.refundAmount !== undefined ? {refundAmount:value.refundAmount} : {}),
    ...(value.refundNetwork !== undefined ? {refundNetwork:value.refundNetwork} : {}),
    ...(value.serviceFeeAmount !== undefined ? { serviceFeeAmount: value.serviceFeeAmount } : {}),
    ...(value.serviceFeeAsset !== undefined ? { serviceFeeAsset: value.serviceFeeAsset } : {}),
    ...(value.feeAsset !== undefined ? { feeAsset: value.feeAsset } : {}),
    ...(value.feeAmount !== undefined ? { feeAmount: value.feeAmount } : {}),
    ts: value.ts,
    ...(value.statusUpdatedAt !== undefined ? {statusUpdatedAt:value.statusUpdatedAt} : {}),
    ...(value.source !== undefined ? { source: value.source } : {}),
    ...(value.merchantId !== undefined ? { merchantId: value.merchantId } : {}),
    ...(value.merchantName !== undefined ? { merchantName: value.merchantName } : {}),
    ...(value.merchantImageUrl !== undefined ? { merchantImageUrl: value.merchantImageUrl } : {}),
    ...(value.paymentMethod !== undefined ? { paymentMethod: value.paymentMethod } : {}),
    ...(value.contextLabel !== undefined ? { contextLabel: value.contextLabel } : {}),
    ...(value.settlementType !== undefined ? { settlementType: value.settlementType } : {}),
    ...(value.fiatCurrency === 'UGX' || value.fiatCurrency === 'NGN' || value.fiatCurrency === 'KES' || value.fiatCurrency === 'TZS' ? { fiatCurrency: value.fiatCurrency } : {}),
    ...(value.amountNgn !== undefined ? { amountNgn: value.amountNgn } : {}),
    ...(value.paycrestStatus !== undefined ? { paycrestStatus: value.paycrestStatus } : {}),
    ...(value.handoffVerified !== undefined ? { handoffVerified:value.handoffVerified } : {}),
    ...(value.source==='bank-withdraw'&&value.payer==='Pocket Cash'&&value.bankCashDebit&&value.bankCashFee?{bankCashDebit:value.bankCashDebit,bankCashFee:value.bankCashFee}:{}),
    ...(value.bankSettlementStatus !== undefined ? { bankSettlementStatus:value.bankSettlementStatus } : {}),
    ...(value.activityLabel !== undefined ? { activityLabel: value.activityLabel } : {}),
    ...(value.direction !== undefined ? { direction: value.direction } : {}),
    ...(value.recipient !== undefined ? { recipient: value.recipient } : {}),
    ...(value.destination !== undefined ? { destination: value.destination } : {}),
    ...(value.bankName !== undefined ? { bankName: value.bankName } : {}),
    ...(value.bankLast4 !== undefined ? { bankLast4: value.bankLast4 } : {}),
    ...(value.accountName !== undefined ? { accountName: value.accountName } : {}),
    ...(value.bankOrderId !== undefined ? { bankOrderId: value.bankOrderId } : {}),
    ...(value.providerReference !== undefined ? { providerReference: value.providerReference } : {}),
    ...(value.supportReference !== undefined ? { supportReference: value.supportReference } : {}),
    ...(value.billToken !== undefined ? { billToken: value.billToken } : {}),
    ...(value.billCategory !== undefined ? { billCategory: value.billCategory } : {}),
    ...(value.billProvider !== undefined ? { billProvider: value.billProvider } : {}),
    ...(value.billTarget !== undefined ? { billTarget: value.billTarget } : {}),
    ...(value.billReference !== undefined ? { billReference: value.billReference } : {}),
    ...(value.refundAction !== undefined ? { refundAction: value.refundAction } : {}),
    ...(value.refundTxHash !== undefined ? { refundTxHash: value.refundTxHash } : {}),
    ...(value.receiptId !== undefined ? { receiptId: value.receiptId } : {}),
    ...(value.receiptUrl !== undefined ? { receiptUrl: value.receiptUrl } : {}),
  }
}

async function readActivitySnapshot(dependencies: PocketActivityHandlerDependencies, identity: VerifiedLinkUser, options: PocketActivityReadOptions) {
  const [history, collections, walletHistory, durableActionRecords, walletAddresses, billsIntents, closedBankPayoutIntents, crossBridges] = await Promise.all([
    dependencies.readHistory(identity.userId, options),
    dependencies.readCollections?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readWalletHistory?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readActions?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readWalletAddresses?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readBills?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readClosedBankPayouts?.(identity.userId, options) ?? Promise.resolve([]),
    dependencies.readCrossBridges?.(identity.userId) ?? Promise.resolve([]),
  ])
  const collectionTitles = new Map(collections.map(link => [link.eventId, link.title]))
  const [collectionPaymentRecords, externalPaymentIntents, posPurchaseRecords] = await Promise.all([
    dependencies.readCollectionPayments?.(collections.map(link => link.eventId), options) ?? Promise.resolve([]),
    dependencies.readExternalPayments?.(walletAddresses, options) ?? Promise.resolve([]),
    dependencies.readPosPurchases?.(walletAddresses, options) ?? Promise.resolve([]),
  ])
  const collectionPayments = collectionPaymentRecords
    .map(sanitizedActivityRow)
    .map(row => ({
      ...row,
      ...(row.merchantFees?{amount:row.merchantFees.netAmount,feeAmount:merchantFeeTotal(row.merchantFees,6)}:{}),
      source: 'collection',
      merchantId: row.eventId,
      contextLabel: collectionTitles.get(row.eventId) || row.memo || 'Collection',
      activityLabel: collectionTitles.get(row.eventId) || 'Collection payment',
      direction: 'in' as const,
      paycrestStatus: row.paycrestStatus || 'confirmed',
      receiptId: paymentReceiptId(row.eventId, row.txHash),
      receiptUrl: `/receipt/${paymentReceiptId(row.eventId, row.txHash)}`,
    }))
  const durableBridges = durableActionRecords.flatMap(record => {
    const row = bridgeActivityRow(record)
    return row ? [row] : []
  })
  const externalPayments = externalPaymentIntents
    .flatMap(intent => {
      const row = externalPaymentActivityRow(intent)
      return row ? [row] : []
    })
  const closedBankPayouts = closedBankPayoutIntents.flatMap(intent => {
    const row = closedBankPayoutActivityRow(intent)
    return row ? [row] : []
  })
  const refundPolicy = dependencies.readBillsRefundPolicy?.() ?? { enabled: false, treasuryAddress: '' }
  const bills = billsIntents.flatMap(intent => {
    const row = billActivityRow(intent, refundPolicy)
    return row ? [row] : []
  })
  const posPurchases=posPurchaseRecords.map(sanitizedActivityRow).map(row=>({...row,source:'purchase',direction:'out' as const,settlementType:'pos_payment',activityLabel:'XPay payment',recipient:row.contextLabel||'Merchant',receiptId:paymentReceiptId(row.eventId,row.txHash),receiptUrl:'/receipt/'+paymentReceiptId(row.eventId,row.txHash)}))
  const contextualTxHashes = new Set([...externalPayments,...posPurchases].map(row => row.chain + ":" + row.txHash.toLowerCase()))
  const allPayments = [...posPurchases, ...externalPayments, ...closedBankPayouts, ...bills, ...collectionPayments, ...crossBridges, ...durableBridges, ...history.payments.map(sanitizedActivityRow), ...walletHistory.map(sanitizedActivityRow)]
    .filter(row => row.source === 'purchase' || row.direction === 'in' || !contextualTxHashes.has(row.chain + ":" + row.txHash.toLowerCase()))
    .filter((row, index, rows) => rows.findIndex(candidate => candidate.chain === row.chain && candidate.txHash === row.txHash && (Boolean(row.txHash) || candidate.eventId === row.eventId) && (
      candidate.source === row.source && (!['wallet-deposit','wallet-withdrawal'].includes(row.source || '') || candidate.eventId === row.eventId) || candidate.source === 'wallet-bridge' || row.source === 'wallet-bridge'
    )) === index)
    .sort((a, b) => b.ts - a.ts)
  const groupedPayments = collapsePocketAssetMoves(allPayments)
  const payments = options.recent ? personalPocketActivity(groupedPayments).slice(0, options.limit) : groupedPayments
  return {
    ok: true,
    payments,
    merchants: options.recent ? [] : history.merchants ?? [],
    collections: options.recent ? [] : collections.map(link => ({
      eventId: link.eventId,
      title: link.title,
      paymentUrl: link.paymentUrl,
      createdAt: link.createdAt,
      updatedAt: link.updatedAt,
    })),
  }
}

export function createPocketActivityHandler(dependencies: PocketActivityHandlerDependencies) {
  return async function pocketActivityHandler(req: Request, res: Response) {
    function fail(status: number, code: PocketErrorCode, message: string, retryable: boolean) {
      return res.status(status).json({ ok: false, error: { code, message, retryable } })
    }

    if (req.method !== 'GET') return fail(405, 'VALIDATION_FAILED', 'Method not allowed.', false)
    const scopeValue = req.query?.scope
    const scope = typeof scopeValue === 'string' ? scopeValue.trim().toLowerCase() : ''
    if (scope && scope !== 'recent') return fail(400, 'VALIDATION_FAILED', 'Activity scope is invalid.', false)
    const options: PocketActivityReadOptions = { recent: scope === 'recent', limit: scope === 'recent' ? 4 : 100 }

    try {
      const identity = await dependencies.verifyUser(req)
      return res.json(await readActivitySnapshot(dependencies, identity, options))
    } catch (error) {
      const normalized = error as Error & { status?: number }
      if (normalized.status === 401) return fail(401, 'AUTH_REQUIRED', normalized.message, false)
      if (normalized.status === 403) return fail(403, 'FORBIDDEN', normalized.message, false)
      if (normalized.status === 429) return fail(429, 'RATE_LIMITED', normalized.message, true)
      if ((normalized.status ?? 0) >= 500) return fail(503, 'PROVIDER_UNAVAILABLE', normalized.message, true)
      return fail(500, 'INTERNAL_ERROR', normalized.message || 'Circle Pocket activity read failed.', true)
    }
  }
}

// A Gateway mint funds the bank order. Its value excludes the source-side fee.
async function pocketBankHistory(owner:string) {
  const history=await listNgPosHistoryForOwner(owner,{repair:false})
  if(!history.payments.some(row=>'source' in row && row.source==='bank-withdraw'))return history
  const intents=await paymentExecutionRepository.listOwned(owner,['bank_payout']).catch(()=>[])
  return {...history,payments:withBankFundingSource(owner,history.payments,intents)}
}

const activityDependencies: PocketActivityHandlerDependencies = {
  verifyUser: verifiedPrivyUser,
  readHistory: pocketBankHistory,
  readCollections: ownerId => pocketPaylinkRepository.listOwned(ownerId),
  readCollectionPayments: listRegisteredPaymentsForEventIds,
  readWalletHistory: (ownerId, options) => readPocketWalletChainActivity(ownerId, {
    timeoutMs: options?.recent ? 900 : 10_000,
    limit: options?.recent ? 8 : 100,
  }),
  readActions: (ownerId, options) => listCirclePocketActions(ownerId, options?.recent ? 20 : 500),
  readCrossBridges: readCrossBridgeActivity,
  readWalletAddresses: readPocketPurchaseWalletAddresses,
  readPosPurchases: listRegisteredPosPurchases,
  readExternalPayments: async walletAddresses => {
    const matches = await Promise.all(walletAddresses.map(walletAddress =>
      paymentExecutionRepository.listByMetadata('payerWallet', walletAddress, ['hosted_checkout', 'service_funding'])
    ))
    return matches.flat()
  },
  readClosedBankPayouts: (ownerId, options) => paymentExecutionRepository.listOwned(
    ownerId,
    ['bank_payout'],
    ['expired', 'failed'],
  ).then(items => items.slice(0, options?.recent ? 4 : 100)),
  readBills: async (ownerId, options) => {
    const config = readVtpassPhase0Config()
    try {
      return await createPocketBillsStore({ config }).listOwnedIntents(ownerId, options?.recent ? 12 : 100)
    } catch (error) {
      // Activity remains available during local development or an emergency
      // Bills rollback. Other durable activity sources must not be hidden just
      // because the isolated Bills store is unavailable.
      if (error instanceof PocketBillsStoreError && error.code === 'BILLS_STORAGE_NOT_CONFIGURED') return []
      throw error
    }
  },
  readBillsRefundPolicy: () => {
    const config = readVtpassPhase0Config()
    return {
      enabled: config.refundsReady && config.circleTreasuryReady,
      treasuryAddress: config.treasuryAddress,
    }
  },
}

const sourceGroups: Record<string, Partial<PocketActivityHandlerDependencies>> = {
  pos: { readHistory: activityDependencies.readHistory },
  resources: { readHistory: async owner => ({ payments: [], merchants: await listNgPosResourcesForOwner(owner) }) },
  collections: { readCollections: activityDependencies.readCollections, readCollectionPayments: activityDependencies.readCollectionPayments },
  wallets: { readWalletHistory: activityDependencies.readWalletHistory },
  actions: { readActions: activityDependencies.readActions },
  purchases: { readWalletAddresses: activityDependencies.readWalletAddresses, readExternalPayments: activityDependencies.readExternalPayments, readPosPurchases: activityDependencies.readPosPurchases },
  payouts: { readClosedBankPayouts: activityDependencies.readClosedBankPayouts },
  bills: { readBills: activityDependencies.readBills, readBillsRefundPolicy: activityDependencies.readBillsRefundPolicy },
}
export async function transformPocketActivitySnapshot(owner:string, snapshot:import('../../src/pocket/lib/pocketSchemas.js').PocketActivityReadData) {
    // Read persisted bank context before publishing wallet logs. This does not
    // poll Paycrest or wait for bank settlement; the workers own that work.
    const [hashes, history, bankRoutes, assetActions, marketplaceRows, sendRows, cashRows, giftRows, markets] = await Promise.all([readXPayConversionHashes(owner), pocketBankHistory(owner), listCirclePocketActions(owner, 500, 'bank-withdraw.route'), listCirclePocketActions(owner, 500),readPocketMarketplaceActivity(owner),cashSendHistory(owner).then(rows=>markCashWithdrawals(owner,rows)).catch(error=>{if(error?.code!=='42P01')console.warn('[pocket-activity] cash send history unavailable');return []}),process.env.POCKET_GATEWAY_ARC_DEPOSIT==='true'?import('./gateway-base-deposits.js').then(m=>m.baseDeposits.cashHistory(owner)).catch(()=>[]):[],process.env.POCKET_ARC_GIFTS_DISABLED==='true'||!process.env.POCKET_ARC_GIFT_AUTHORITY_KEY?[]:arcGiftActivity(owner,queryDurablePostgres,'0x9430879Ea41304a26289E85F4cefcCcaCa85c2b0').catch(()=>{console.warn('[pocket-activity] Arc gifts unavailable');return []}),readMarketEvents(owner).catch(()=>undefined)])
    const bankRows = history.payments.map(sanitizedActivityRow)
    const assetRows = assetActions.flatMap(record => { const row = bridgeActivityRow(record); return row ? [row] : [] })
    const closedRecords=assetActions.filter(record=>['cancelled','not_submitted'].includes(record.status)&&!record.metadata?.txHash)
    const closedApprovals=new Set(closedRecords.filter(record=>record.action==='wallet.swap').map(record=>record.resourceId||record.idempotencyKey.replace(/^pocket:arc-swap:/,'')))
    const closedNativeEvents=new Set(closedRecords.filter(record=>record.action==='wallet.native-swap'&&!(record.status==='not_submitted'&&record.metadata?.purpose==='cash'&&record.metadata.approvalOutcome!=='cancelled')).map(record=>'pocket-native-swap:'+record.id))
    const retained=snapshot.payments.filter(row=>{
      if(row.source!=='wallet-swap'||row.txHash||['completed','confirmed','paid','success','successful','refunded'].includes(row.paycrestStatus||''))return true
      return !closedNativeEvents.has(row.eventId)&&!(row.chain==='arc'&&closedApprovals.has(row.providerReference||''))
    })
    const linkedRows = mergePocketActivityRows(retained, assetRows).map(row => {
      if (row.source !== 'wallet-bridge' || row.fundingParent) return row
      const route = bankRoutes.find(item => item.metadata?.txHash?.toLowerCase() === row.txHash.toLowerCase() && item.metadata?.source === row.chain)
      const parent = route?.metadata?.intentId && bankRows.find(item => item.source === 'bank-withdraw' && item.providerReference === route.metadata!.intentId)
      return parent ? {...row,fundingParent:'bank-withdraw:'+route!.metadata!.intentId,fundingPayment:parent} : row
    })
    const key=(row:PocketActivityRow)=>row.chain+':'+(row.chain==='solana'?row.txHash:row.txHash?.toLowerCase())
    const creditedHashes=new Set([...cashRows,...sendRows].filter(row=>row.txHash).map(key))
    const ngnRows=process.env.POCKET_NAIRA_FUNDING==='true'&&(await import('./naira-access.js')).nairaOwner(owner)?await import('./naira-orders.js').then(m=>m.nairaHistory(owner)).catch(()=>[]):[]
    const payments:PocketActivityRow[] = [...ngnRows,...sendRows,...cashRows,...collapsePocketAssetMoves(groupPocketPaymentFunding(mergePocketActivityRows(linkedRows, [...bankRows,...marketplaceRows]))).filter(row=>!creditedHashes.has(key(row)))].sort((a,b)=>b.ts-a.ts)
    for (const row of payments) for (const funding of row.paymentFunding || []) {
      hashes.add(funding.txHash.toLowerCase())
      if (funding.destinationTxHash) hashes.add(funding.destinationTxHash.toLowerCase())
    }
    const visible=mergeArcGiftActivity(payments.filter(row => !row.txHash || !hashes.has(row.txHash.toLowerCase())),giftRows)
    return { ...snapshot, dismissedSwapApprovalIds:[...new Set([...(snapshot.dismissedSwapApprovalIds||[]),...closedApprovals,...closedNativeEvents])], groupedTransactionHashes: [...hashes], payments: markets?mergeMarketEvents(visible,markets):visible }
  }

export default createDurablePocketActivityHandler({
  verifyUser: verifiedPrivyUser,
  transformSnapshot: transformPocketActivitySnapshot,
  sources: { checkouts: async owner=>({payments:await readPocketCheckoutActivity(await readPocketPurchaseWalletAddresses(owner)),merchants:[],collections:[]}), bsc: async owner=>({payments:await readBscWalletActivity(owner),merchants:[],collections:[]}), ...Object.fromEntries(nativeHistoryNetworks.map(network=>['native-'+network,(owner:string)=>readPocketNativeHistory(owner,network)])), earn: readPocketEarnNoticeActivity, esim: readPocketEsimActivity, ...Object.fromEntries(Object.entries(sourceGroups).map(([name, group]) => [name, async (userId: string) =>
    readActivitySnapshot({ verifyUser: verifiedPrivyUser, readHistory: async () => ({ payments: [] }), ...group }, { userId } as VerifiedLinkUser, { recent: false, limit: 100 }),
  ])) },
})

/** Persisted purchase truth only: no wallet RPC scans or provider polling. */
export async function readPocketNotificationActivity(owner:string) {
 const {readWalletHistory,readCollections,readCollectionPayments,...dependencies}=activityDependencies
 const [snapshot,checkouts]=await Promise.all([readActivitySnapshot(dependencies,{userId:owner} as VerifiedLinkUser,{recent:false,limit:100}),readPocketPurchaseWalletAddresses(owner).then(readPocketCheckoutActivity)])
 const rows=mergePocketActivityRows(snapshot.payments,checkouts)
 const routes=await listCirclePocketActions(owner,500,'bank-withdraw.route')
 return mergePocketActivityRows([],rows).map(row=>row.source==='wallet-bridge'&&routes.some(r=>r.metadata?.source===row.chain&&r.metadata?.txHash?.toLowerCase()===row.txHash.toLowerCase())?{...row,fundingParent:row.fundingParent||'bank-withdraw:linked'}:row)
}


