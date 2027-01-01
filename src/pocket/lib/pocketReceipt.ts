import {isCashFunding} from './pocketCashConversion'
import { pocketBankStatus } from './pocketBankStatus'
import { isOutgoingPosPurchase } from './pocketPurchaseKind'
import type { PaylinkReceipt } from '../../lib/paymentReceiptPdf'
import type { PocketActivityRow } from '../models/pocketActivity'

export type PocketReceiptKind = 'money_in' | 'money_out' | 'bill_purchase' | 'app_purchase' | 'asset_swap'
export type PocketReceiptAvailability = 'ready' | 'pending' | 'none'

const FINAL_STATUSES = new Set([
  'completed',
  'confirmed',
  'delivered',
  'paid',
  'refunded',
  'reversed',
  'settled',
  'successful',
  'test complete',
  'validated',
])

const PENDING_STATUSES = new Set([
  'bridging',
  'deposited',
  'fulfilled',
  'fulfilling',
  'needs review',
  'payout incomplete',
  'paid pending',
  'pending',
  'processing',
  'reconciling',
  'refund available',
  'refund pending',
  'refunding',
  'settling',
  'submitted',
  'verification pending',
])

function normalizedSource(row: PocketActivityRow) {
  return String(row.source || '').trim().toLowerCase().replace(/_/g, '-')
}

function normalizedSettlement(row: PocketActivityRow) {
  return String(row.settlementType || '').trim().toLowerCase()
}

export function isPocketSwap(row: PocketActivityRow) {
  return ['wallet-swap', 'stock-swap'].includes(normalizedSource(row)) || normalizedSettlement(row) === 'wallet_swap'
}

export function pocketActivityStatus(row: PocketActivityRow) {
  const status = String(row.paycrestStatus || '').trim().toLowerCase()
  const source = normalizedSource(row)
  if (source.startsWith('bank-') || normalizedSettlement(row) === 'instant_fiat') return pocketBankStatus(row.bankSettlementStatus || status, source, /^0x[a-f0-9]{64}$/i.test(row.txHash), row.handoffVerified === true)
  return status || 'status unavailable'
}

export function pocketReceiptKind(row: PocketActivityRow): PocketReceiptKind | null {
  const source = normalizedSource(row)
  const settlement = normalizedSettlement(row)

  // Swaps use the same transaction-details flow as bridges, not payment exports.
  if (isPocketSwap(row)) return null
  if (source?.startsWith('stock-')||source==='earn-deposit'||source==='earn-withdraw')return null
  if (source === 'wallet-bridge' || settlement === 'wallet_bridge') return null
  if (source === 'bills' || settlement === 'bill_payment' || settlement.startsWith('bill_payment:')) return 'bill_purchase'
  if (settlement === 'hosted_checkout') return row.direction === 'in' ? 'money_in' : 'money_out'
  if (source === 'marketplace-bank') return 'money_out'
  if (source === 'xpay') return row.direction === 'in' ? 'money_in' : 'app_purchase'
  if (source === 'esim') return 'app_purchase'
  if (isOutgoingPosPurchase(row)) return 'app_purchase'
  if (source === 'purchase' || source === 'app-pay' || settlement === 'app_pay' || settlement === 'hosted_checkout' || settlement === 'service_funding') return 'app_purchase'
  if (source === 'gift') return row.direction === 'in' ? 'money_in' : 'money_out'
  if (source === 'wallet-deposit') return 'money_in'
  if (source === 'collection') return 'money_in'
  if (source === 'request') return row.direction === 'in' ? 'money_in' : 'money_out'
  if (source === 'wallet-withdrawal') return 'money_out'
  if (source === 'bank-withdraw') return 'money_out'
  if (source === 'bank-send' || source === 'bank-receive' || source === 'ngpos' || source === 'pos') return 'money_in'
  if (settlement === 'paycrest_onramp') return 'money_in'
  if (settlement === 'instant_fiat') return row.direction === 'out' ? 'money_out' : 'money_in'
  if (settlement === 'wallet_transfer') return row.direction === 'in' ? 'money_in' : row.direction === 'out' ? 'money_out' : null
  return null
}

export function pocketReceiptAvailability(row: PocketActivityRow): PocketReceiptAvailability {
  const kind = pocketReceiptKind(row)
  if (!kind) return 'none'
  const source = normalizedSource(row)
  if (kind === 'money_out' && source === 'wallet-withdrawal' && !String(row.recipient || '').trim()) return 'none'
  if (kind === 'money_in' && source === 'wallet-deposit' && row.chain === 'solana' && (!row.payer || row.payer === 'Solana wallet')) return 'none'
  const status = pocketActivityStatus(row)
  if (source === 'request' && ['awaiting response', 'accepted', 'declined', 'cancelled'].includes(status)) return 'pending'
  if (FINAL_STATUSES.has(status)) return 'ready'
  if (PENDING_STATUSES.has(status) || status === 'reversing' || ['failed', 'cancelled', 'canceled', 'rejected', 'expired'].includes(status)) return 'pending'
  return 'none'
}

export function pocketBillTitle(category?: string): string {
  return category === 'data' ? 'Data purchase' : category === 'airtime' ? 'Airtime purchase' : category === 'tv' ? 'TV subscription' : category === 'electricity' ? 'Electricity purchase' : 'Bill purchase'
}

export function pocketMovementTitle(row: PocketActivityRow): string {
  if (normalizedSource(row) === 'marketplace-bank') return 'Withdrawal'
  if (normalizedSource(row) === 'marketplace-refund') return 'Refund'
  if (normalizedSource(row) === 'marketplace-payout') return 'Withdrawal'
  if(row.settlementType==='hosted_checkout')return 'Web payment '+(row.direction==='in'?'received':'sent')
  if(isCashFunding(row))return ['completed','confirmed','successful'].includes(pocketActivityStatus(row))?'Added to cash balance':'Cash funding'
  if (isPocketSwap(row)) return 'Swap'
  if (normalizedSource(row)==='stock-buy') return 'Stock purchased'
  if (normalizedSource(row)==='stock-sell') return 'Stock sold'
  if (normalizedSource(row)==='stock-swap') return 'Swap complete'
  if (normalizedSource(row) === 'earn-deposit') return FINAL_STATUSES.has(pocketActivityStatus(row))?'Added to Earn':'Earn deposit'
  if (normalizedSource(row) === 'earn-withdraw') return FINAL_STATUSES.has(pocketActivityStatus(row))?'Withdrawn from Earn':'Earn withdrawal'
  if (normalizedSource(row) === 'esim') return pocketActivityStatus(row) === 'refunded' ? 'eSIM refunded' : 'eSIM purchase'
  if (normalizedSource(row) === 'wallet-bridge') return (row.assetSymbol || 'USDC') + ' bridge'
  if (normalizedSource(row) === 'wallet-swap') return (row.assetSymbol || 'USDC') + ' swap'
  const kind = pocketReceiptKind(row)
  if (normalizedSource(row) === 'gift') return row.paycrestStatus === 'refunded' ? 'Gift refunded' : row.direction === 'in' ? 'Gift received' : 'Gift funded'
  if (normalizedSource(row) === 'xpay' && row.direction === 'in') return 'Incoming'
  if (normalizedSource(row) === 'request' && ['pending', 'awaiting response', 'accepted', 'declined', 'cancelled'].includes(pocketActivityStatus(row))) return 'USDC request'
  if (normalizedSource(row) === 'request' || normalizedSource(row) === 'collection') return 'Request payment'
  if (normalizedSource(row).startsWith('bank-')) return 'Bank transfer'
  if (kind === 'bill_purchase') return pocketBillTitle(row.billCategory)
  if (kind === 'app_purchase' || isOutgoingPosPurchase(row) || ['pos', 'ngpos'].includes(normalizedSource(row))) return 'Merchant payment'
  return row.direction === 'in' || kind === 'money_in' ? 'Incoming' : 'Outgoing'
}

// Reuse the existing receipt reference; exports must never mint a new identifier.
export function pocketActivityReference(row: PocketActivityRow): string {
  if(row.settlementType==='hosted_checkout'&&row.receiptId)return row.receiptId
  return row.providerReference || row.billReference || row.txHash || row.eventId
}

export function pocketActivityReceipt(row: PocketActivityRow, options: { allowPending?: boolean } = {}): PaylinkReceipt | null {
  const kind = pocketReceiptKind(row)
  const availability = pocketReceiptAvailability(row)
  if (!kind || (availability !== 'ready' && !(options.allowPending && availability === 'pending'))) return null

  const source = normalizedSource(row)
  const category = row.billCategory || 'airtime'
  const reference = pocketActivityReference(row)
  const bankDestination = [row.accountName, row.bankName, row.bankLast4 ? `****${row.bankLast4}` : ''].filter(Boolean).join(' · ')
  const recipient = row.recipient || (kind === 'app_purchase' ? row.memo : '') || row.contextLabel || row.merchantId || '-'
  const destination = row.destination || bankDestination || row.contextLabel || `${row.chain === 'bsc' ? 'BNB Chain' : row.chain || 'Base'} ${row.assetSymbol || 'USDC'} wallet`

  return {
    cashFunding: isCashFunding(row),
    paymentFunding: row.paymentFunding,
    giftState: row.giftState,
    giftRecipient: row.giftRecipient,
    type: kind === 'bill_purchase' ? category : kind,
    receiptId: row.receiptId || row.billReference || row.eventId,
    receiptHash: row.txHash || reference,
    title: pocketMovementTitle(row),
    marketplaceName: ['marketplace-refund','marketplace-payout','marketplace-bank'].includes(source) ? row.merchantName || (row.contextLabel?.match(/^(.*) - (?:Refund|Payout)$/)?.[1]) : undefined,
    status: pocketActivityStatus(row),
    bankSettlementStatus: source === 'bank-withdraw' || source === 'xpay' ? row.bankSettlementStatus || row.paycrestStatus : undefined,
    eventId: row.eventId,
    txHash: row.txHash,
    refundTxHash: row.refundTxHash,
    chain: row.chain || 'base',
    payer: row.payer,
    memo: row.memo,
    amount: row.amount,
    feeAmount: row.feeAmount,
    payerFees: row.direction === 'out' ? row.payerFees : undefined,
    marketplaceDebitAmount: row.marketplaceDebitAmount,
    receiptAudience: row.receiptAudience || (row.settlementType==='hosted_checkout'?(row.direction==='in'?'merchant':'payer'):undefined),
    marketplaceBankFees: row.marketplaceBankFees,
    merchantFees: row.direction==='in'?row.merchantFees:undefined,
    feeAsset: row.feeAsset,
    amountNgn: row.settlementType==='hosted_checkout'&&row.direction!=='in'?undefined:row.amountNgn,
    fiatCurrency: row.settlementType==='hosted_checkout'&&row.direction!=='in'?undefined:row.fiatCurrency,
    asset: row.assetSymbol || 'USDC',
    createdAt: row.ts,
    source,
    merchantId: row.merchantId,
    paymentMethod: row.paymentMethod,
    settlementType: kind === 'bill_purchase' ? `bill_payment:${category}` : row.settlementType,
    variant: kind === 'bill_purchase' ? 'bills' : 'general',
    providerName: kind === 'bill_purchase' ? row.billProvider || row.memo : undefined,
    recipient,
    destination: kind === 'asset_swap' ? row.contextLabel || undefined : destination,
    targetLabel: kind === 'bill_purchase' ? category === 'electricity' ? 'Meter Number' : category === 'tv' ? 'Smartcard Number' : 'Phone Number' : undefined,
    targetValue: kind === 'bill_purchase' ? row.billTarget || row.contextLabel || '-' : undefined,
    narration: source === 'request' && ['pending', 'awaiting response', 'accepted', 'declined', 'cancelled'].includes(pocketActivityStatus(row)) ? 'No payment made.' : row.memo,
    referenceId: reference,
    billToken: kind === 'bill_purchase' ? row.billToken : undefined,
    brandName: 'Pocket',
    brandKind: 'pocket',
  }
}
