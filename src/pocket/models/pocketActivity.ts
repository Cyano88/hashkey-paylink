import type {MerchantPaymentFees} from '../../lib/merchantPaymentFees'
import type { PocketPaymentFunding } from '../lib/pocketPaymentFunding'
import type { PocketPendingBridge } from '../lib/pocketPendingBridge'

export type PocketActivityRow = {
  payerFees?:import('../../lib/payerCheckoutFees').PayerCheckoutFeeEvidence
  marketplaceDebitAmount?:string
  receiptAudience?:'payer'|'merchant'|'seller'|'marketplace'
  marketplaceBankFees?:import('../../lib/paymentReceiptPdf').PaylinkReceipt['marketplaceBankFees']

  merchantFees?:MerchantPaymentFees
  merchantNetAmount?: string
  merchantName?: string
  merchantImageUrl?: string
  paymentMethod?: 'wallet' | 'card' | 'bank_transfer'
  cashFunding?: boolean
  cashNativeFee?: string
  cashNativeFeeAsset?: string
  receiptInputUsdPrice?: number
  receiptOutputUsdPrice?: number
  cashInputUsdPrice?: number
  cashReceivedAmount?: string
  giftState?: 'funded' | 'claimed' | 'refunded'
  giftRecipient?: string
  giftCount?:number
  giftUnlock?:number
  giftExpiry?:number
  giftOpened?:boolean
  fundingOnly?: boolean
  paymentFunding?: PocketPaymentFunding[]
  fundingParent?: string
  fundingPayment?: PocketActivityRow
  xpayCheckoutId?: string
  assetSymbol?: string
  bridge?: PocketPendingBridge
  eventId: string
  txHash: string
  chain: string
  payer: string
  memo: string
  feeAsset?: string
  failureReason?: string
  serviceFeeAmount?: string
  serviceFeeAsset?: string
  feeAmount?: string
  amount: string
  requestedAmount?: string
  ts: number
  statusUpdatedAt?: number
  source?: string
  merchantId?: string
  contextLabel?: string
  settlementType?: string
  fiatCurrency?: 'NGN' | 'UGX' | 'KES' | 'TZS'
  amountNgn?: string
  bridgeSettlementPending?: boolean
  handoffVerified?: boolean
  bankSettlementStatus?: string
  paycrestStatus?: string
  activityLabel?: string
  predictionTicker?: string
  predictionPnlUsd?: number
  predictionCostUsd?: number
  predictionResult?: 'won' | 'lost'
  predictionSide?: 'up' | 'down'
  direction?: 'in' | 'out'
  recipient?: string
  destinationAsset?: string
  receivedAmount?: string
  destinationTxHash?: string
  destination?: string
  bankName?: string
  bankLast4?: string
  accountName?: string
  bankOrderId?: string
  providerReference?: string
  supportReference?: string
  billToken?: string
  billCategory?: 'airtime' | 'data' | 'tv' | 'electricity'
  billProvider?: string
  billTarget?: string
  billReference?: string
  refundAction?: 'claim' | 'check'
  refundTxHash?: string
  refundAsset?: string
  refundAmount?: string
  refundNetwork?: string
  receiptId?: string
  receiptUrl?: string
}
