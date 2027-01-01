import {currencyFirst,moneyParts} from './moneyPresentation'
import {poweredByHashPayLink,paymentTagline} from './brandCopy'
import {receiptIconKind,receiptIconPaths,receiptMoney,receiptTokenLogo} from './receiptIdentity'
import {payerCheckoutFeeRows,type PayerCheckoutFeeEvidence} from './payerCheckoutFees'
import {formatUnits,parseUnits} from 'viem'
import {marketplaceFeeAmount,type MarketplaceWalletReceiptAmounts} from './marketplaceFeeDisplay'
import type {MerchantPaymentFees} from './merchantPaymentFees'
import {checkoutPriceLabel,type CheckoutPricing} from './checkoutPricing'
import {pocketApiUrl} from '../pocket/lib/pocketRoutes'
import {pocketPaymentMethodPaths} from '../pocket/lib/pocketPaymentMethodPaths'
import {webPaymentMethodLabel} from '../pocket/lib/pocketWebPaymentMethod'
import { pocketFundingRoute, type PocketPaymentFunding } from '../pocket/lib/pocketPaymentFunding'
import { CHAIN_META, type ChainKey } from './chains'
import {formatPocketDisplayAmount} from '../pocket/lib/pocketMoney'
import {pocketCashIconPaths} from '../pocket/lib/pocketCashIcon'

export type PaylinkReceipt = {
  cashFunding?: boolean
  fundingDetails?:{account:string;requestId:string;deliveryTransaction?:string}
  receiptAudience?:'payer'|'merchant'|'seller'|'marketplace'

  marketplaceName?: string
  marketplaceDebitAmount?:string
  payerFees?:PayerCheckoutFeeEvidence
  marketplaceBankFees?:{quoteId:string;debitUnits:string;ngnPaidMinor:string;exchangeRate?:string;chargedCommissionUnits?:string;chargedProviderFeeUnits?:string;chargedNetworkFeeUnits?:string}
  marketplaceWalletFees?:MarketplaceWalletReceiptAmounts
  merchantFees?:MerchantPaymentFees
  merchantSettlementAmount?:string
  pricing?:CheckoutPricing
  paymentMethod?: 'wallet' | 'card' | 'bank_transfer'
  giftState?: 'funded' | 'claimed' | 'refunded'
  giftRecipient?: string
  paymentFunding?: PocketPaymentFunding[]
  type: string
  receiptId: string
  receiptHash: string
  title: string
  status: string
  eventId: string
  txHash: string
  refundTxHash?: string
  chain: string
  payer: string
  memo: string
  amount: string
  feeAmount?: string
  feeAsset?: string
  requestedAmount?: string
  asset: string
  createdAt: number
  source?: string
  merchantId?: string
  bankSettlementStatus?: string
  settlementType?: string
  fiatCurrency?: string
  amountNgn?: string
  variant?: 'general' | 'bills'
  providerName?: string
  recipient?: string
  destination?: string
  targetLabel?: string
  targetValue?: string
  narration?: string
  referenceId?: string
  billToken?: string
  agreementId?: string
  agreementStatus?: 'completed' | 'cancelled' | 'refunded'
  agreementTemplate?: string
  escrowAddress?: string
  releasedAmount?: string
  returnedAmount?: string
  brandName?: string
  brandImageUrl?: string
  brandKind?: 'pocket' | 'partner' | 'hashpaylink'
  proof?: {
    receiptHash?: string
    ogRootHash?: string
    ogTxHash?: string
    ogExplorer?: string
  }
}

export type UnifiedReceiptRow = { label: string; value: string; mono?: boolean }

export type UnifiedReceiptView = {
  amountLabel?: string
  variant: 'general' | 'bills'
  badge: string
  amount: string
  timestamp: string
  rows: UnifiedReceiptRow[]
  reference: string
}

export type ReceiptLookupResponse = {
  ok?: boolean
  error?: string
  receipt?: PaylinkReceipt
}

export type X402ReceiptLike = {
  type?: string
  activityId?: string
  receiptId?: string
  receiptHash?: string
  agentSlug?: string
  title?: string
  amount?: string
  asset?: string
  chain?: string
  txHash?: string
  payer?: string
  memo?: string
  merchantId?: string
  source?: string
  settlementType?: string
  detail?: string
  createdAt?: number
  brandName?: string
  brandImageUrl?: string
  brandKind?: 'pocket' | 'partner' | 'hashpaylink'
  proof?: Record<string, unknown>
  og?: {
    rootHash?: string
    ogTxHash?: string
    ogExplorer?: string
  }
}

export function createX402PaylinkReceipt(receipt: X402ReceiptLike, activityId: string): PaylinkReceipt {
  const proof = receipt.proof ?? {}
  const txRef = String(proof.transaction ?? receipt.txHash ?? '')
  const proofHash = String(proof.proofHash ?? proof.receiptHash ?? receipt.receiptHash ?? receipt.activityId ?? activityId)
  const amount = normalizeX402ReceiptAmount(receipt.amount, proof.amount)
  const payer = String(proof.payer ?? proof.buyerAgent ?? receipt.payer ?? '')
  const creator = String(proof.seller ?? proof.sellerAgent ?? receipt.merchantId ?? '')
  const source = receipt.source === 'streampay' ? 'streampay' : 'x402'
  const settlementType = receipt.settlementType || (source === 'streampay' ? 'checkpoint-escrow' : 'circle-gateway-x402')
  return {
    type: receipt.type || 'circle_gateway_x402_receipt',
    receiptId: receipt.activityId ?? activityId,
    receiptHash: proofHash,
    title: receipt.title || 'Creator content unlocked',
    status: 'confirmed',
    eventId: String(proof.service ?? receipt.agentSlug ?? 'creator-x402'),
    txHash: txRef || proofHash,
    chain: 'arc',
    payer,
    memo: receipt.detail || 'Creator content unlocked by Circle Gateway x402',
    amount,
    asset: 'USDC',
    createdAt: receipt.createdAt ?? Date.now(),
    source,
    merchantId: creator,
    settlementType,
    brandName: receipt.brandName,
    brandImageUrl: receipt.brandImageUrl,
    brandKind: receipt.brandKind,
    proof: {
      receiptHash: proofHash,
      ogRootHash: receipt.og?.rootHash ? String(receipt.og.rootHash) : String(proof.ogRootHash ?? ''),
      ogTxHash: receipt.og?.ogTxHash ? String(receipt.og.ogTxHash) : String(proof.ogTxHash ?? ''),
      ogExplorer: receipt.og?.ogExplorer ? String(receipt.og.ogExplorer) : String(proof.ogExplorer ?? ''),
    },
  }
}

function normalizeX402ReceiptAmount(receiptAmount?: string, proofAmount?: unknown) {
  const humanAmount = parseHumanUsdcAmount(receiptAmount)
  if (humanAmount) return humanAmount
  const proofText = String(proofAmount ?? '')
  const proofMatch = proofText.match(/-?\d+(?:\.\d+)?/)
  if (!proofMatch) return '0'
  const numeric = Number(proofMatch[0])
  if (!Number.isFinite(numeric)) return '0'
  const absolute = Math.abs(numeric)
  const normalized = !proofText.includes('.') && absolute >= 1_000
    ? absolute / 1_000_000
    : absolute
  return normalized.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })
}

function parseHumanUsdcAmount(value?: string) {
  const text = String(value ?? '').trim()
  if (!text) return ''
  const match = text.match(/-?\d+(?:\.\d+)?/)
  if (!match) return ''
  const numeric = Math.abs(Number(match[0]))
  if (!Number.isFinite(numeric)) return ''
  return numeric.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 6 })
}

export function receiptChainKey(value?: string): ChainKey | 'xlayer' | undefined {
  const chain = String(value || '').toLowerCase()
  return chain === 'xlayer' ? 'xlayer' : Object.prototype.hasOwnProperty.call(CHAIN_META, chain) ? chain as ChainKey : undefined
}

// Settlement receipts preserve micro-unit precision without redundant trailing zeros.
function marketplaceReceiptAmount(value: string) {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) return value
  const fraction = (match[2] || '').replace(/0+$/, '').padEnd(2, '0')
  return match[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '.' + fraction
}

export function compactReceiptAmount(value?: string, asset = 'USDC') {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return value || '0'
  if (['USDC','USDT'].includes(asset.toUpperCase())) return formatPocketDisplayAmount(numeric)
  return numeric.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 })
}

export function paymentReceiptFileName(receipt?: PaylinkReceipt) {
  const prefix = receipt?.source === 'streampay' ? 'hashpaylink'
    : receipt?.source === 'arc-agreement' ? 'arc-agreement'
    : receipt?.source === 'agentic-checkout' ? 'agent-checkout'
    : receipt?.source === 'bank-receive' ? 'bank-receive'
    : receipt?.source === 'bank-send' ? 'bank-send'
    : receipt?.source === 'ngpos' ? 'pos'
    : receipt?.source === 'polymarket-funding' ? 'polymarket-funding'
    : receipt?.source === 'x402' ? 'hashpaylink'
    : 'paylink'
  const brand = receipt?.brandKind === 'pocket' ? 'pocket' : 'hashpaylink'
  return `${brand}-${prefix}-receipt-${receipt?.receiptId.slice(0, 10) || 'receipt'}.pdf`
}

export function paymentReceiptImageFileName(receipt?: PaylinkReceipt) {
  return paymentReceiptFileName(receipt).replace(/\.pdf$/i, '.jpg')
}

export type PaymentReceiptBrand = {
  kind: 'pocket' | 'partner' | 'hashpaylink'
  name: string
  imageUrl: string
}

export function paymentReceiptBrand(receipt?: PaylinkReceipt): PaymentReceiptBrand {
  if (receipt?.brandKind === 'pocket' || receipt?.brandName === 'Pocket') {
    return { kind: 'pocket', name: 'Pocket', imageUrl: '' }
  }
  if (receipt?.source === 'hosted_checkout' || receipt?.settlementType === 'hosted_checkout') {
    return { kind: 'partner', name: receipt.recipient || 'Merchant', imageUrl: receipt.brandImageUrl || '' }
  }
  if (receipt?.brandName) {
    return { kind: 'partner', name: receipt.brandName, imageUrl: receipt.brandImageUrl || '' }
  }
  return { kind: 'hashpaylink', name: 'Hash PayLink', imageUrl: '/hash-logo-transparent.png' }
}

function fmtTime(value?: number) {
  if (!value) return '-'
  return new Date(value).toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

function formatNgn(value?: string) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return ''
  return `\u20A6${numeric.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function titleCase(value: string) {
  return value.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}

function receiptType(receipt: PaylinkReceipt) {
  const settlement = String(receipt.settlementType || '').toLowerCase()
  if (receipt.variant === 'bills' || receipt.source === 'bills' || settlement === 'bill_payment') {
    const category = settlement.replace(/^bill_payment:?/, '') || receipt.type
    return titleCase(category || 'Bill payment')
  }
  if (receipt.brandKind === 'pocket' || receipt.brandName === 'Pocket') return receipt.title || (receipt.type === 'money_in' ? 'Received' : receipt.type === 'money_out' ? 'Sent' : 'Payment')
  if (receipt.source === 'bank-send' || settlement === 'paycrest_onramp') return 'USDC Settlement'
  if (receipt.source === 'bank-receive' || settlement === 'instant_fiat') return 'Bank Transfer'
  if (receipt.source === 'ngpos') return 'XPay payment'
  if (receipt.source === 'polymarket-funding' || settlement === 'polymarket_bridge') return 'External Funding'
  if (receipt.source === 'agentic-checkout' || receipt.source === 'x402' || settlement.includes('x402')) return 'Agent Payment'
  if (receipt.source === 'streampay') return settlement === 'checkpoint-escrow' ? 'Checkpoint Release' : 'Creator Payment'
  return titleCase(receipt.settlementType || receipt.source || 'USDC Payment')
}

function electricityProviderBadge(provider?: string) {
  const name = String(provider || '').trim()
  const abbreviation = name.match(/\b(AEDC|PHED|PHEDC|IKEDC|EKEDC|IBEDC|EEDC|KEDCO|KAEDCO|JED|JEDC|BEDC|YEDC|APLE)\b/i)
  if (abbreviation) return abbreviation[0].toUpperCase()
  const providers: [RegExp, string][] = [
    [/abuja/i, 'AEDC'], [/port\s*harcourt/i, 'PHED'], [/ikeja/i, 'IKEDC'],
    [/eko\b/i, 'EKEDC'], [/ibadan/i, 'IBEDC'], [/enugu/i, 'EEDC'],
    [/kano/i, 'KEDCO'], [/kaduna/i, 'KAEDCO'], [/jos/i, 'JED'],
    [/benin/i, 'BEDC'], [/yola/i, 'YEDC'], [/aba\b/i, 'APLE'],
  ]
  return providers.find(([pattern]) => pattern.test(name))?.[1] || 'Electricity'
}

export function paymentReceiptView(receipt: PaylinkReceipt): UnifiedReceiptView {
 const view=rawPaymentReceiptView(receipt)
 return {...view,amount:currencyFirst(view.amount),rows:view.rows.map(row=>({...row,value:currencyFirst(row.value)}))}
}
function rawPaymentReceiptView(receipt: PaylinkReceipt): UnifiedReceiptView {
  const variant = receipt.variant === 'bills' || receipt.source === 'bills' || String(receipt.settlementType || '').startsWith('bill_payment') ? 'bills' : 'general'
  const networkKey = receiptChainKey(receipt.chain)
  const network = networkKey === 'xlayer' ? 'X Layer' : networkKey ? CHAIN_META[networkKey].label : titleCase(receipt.chain || 'Network unavailable')
  const localAmount = receipt.amountNgn ? receiptMoney(receipt.amountNgn,receipt.fiatCurrency||'NGN') : ''
  const pocketUsdc = paymentReceiptBrand(receipt).kind === 'pocket' && receipt.asset === 'USDC' && receipt.amount !== '' && Number.isFinite(Number(receipt.amount))
  const bankPayout = ['bank-withdraw', 'bank-receive', 'bank-send'].includes(receipt.source || '') || String(receipt.settlementType || '').toLowerCase() === 'instant_fiat'
  const pocketLocalPayment = paymentReceiptBrand(receipt).kind === 'pocket' && (bankPayout || variant === 'bills')
  const bankLocalAmount = (bankPayout || pocketLocalPayment) && localAmount ? receiptMoney(receipt.amountNgn!,receipt.fiatCurrency||'NGN') : ''
  const amount = bankLocalAmount || (!pocketUsdc && localAmount) || `${compactReceiptAmount(receipt.amount, receipt.asset)} ${receipt.asset}`
  const reference = receipt.referenceId || receipt.txHash || receipt.receiptHash || receipt.receiptId
  const type = receiptType(receipt)
  if(receipt.source==='polymarket-funding'||receipt.settlementType==='service_funding'||receipt.settlementType==='polymarket_bridge')return {
    variant:'general',badge:'Polymarket funding',amountLabel:'Amount paid',amount:receiptMoney(receipt.amount,receipt.asset),timestamp:fmtTime(receipt.createdAt),reference,rows:[
      {label:'Payment method',value:webPaymentMethodLabel(receipt.paymentMethod)},
      {label:'Network',value:network},
      {label:'Destination',value:receipt.fundingDetails?.account||receipt.destination||'Polymarket account'},
      ...(receipt.fundingDetails?.deliveryTransaction?[{label:'Delivery transaction',value:receipt.fundingDetails.deliveryTransaction,mono:true}]:[]),
    ]
  }
  if(receipt.source==='hosted_checkout'||receipt.settlementType==='hosted_checkout')return {
    variant:'general',badge:'Web payment',amount:receipt.payerFees?payerCheckoutFeeRows(receipt.amount,receipt.payerFees)[3].value:checkoutPriceLabel(receipt.pricing,receiptMoney(receipt.amount,receipt.asset)),timestamp:fmtTime(receipt.createdAt),reference,
    rows:[
      ...(receipt.payerFees?payerCheckoutFeeRows(receipt.amount,receipt.payerFees).slice(0,-1):[]),
      ...(receipt.pricing?[{label:'Paid with',value:compactReceiptAmount(receipt.amount,receipt.asset)+' '+receipt.asset},{label:'Exchange rate',value:'1 '+receipt.pricing.paymentAsset+' = '+receipt.pricing.rate+' '+receipt.pricing.currency}]:[]),
      ...(receipt.brandKind==='pocket'?[{label:'Type',value:webPaymentMethodLabel(receipt.paymentMethod)},{label:'Direction',value:receipt.type==='money_in'?'Received':'Sent'}]:[]),
      {label:receipt.type==='money_in'?'Business':'Paid to',value:receipt.recipient||'Business'},
      ...(receipt.brandKind!=='pocket'?[{label:'Type',value:webPaymentMethodLabel(receipt.paymentMethod)}]:[]),
      {label:'Network',value:network},
      ...(receipt.type==='money_in'&&receipt.amountNgn&&receipt.fiatCurrency?[{label:'Merchant settlement',value:compactReceiptAmount(receipt.merchantSettlementAmount||receipt.amountNgn)+' '+receipt.fiatCurrency}]:[]),
      ...(receipt.brandKind==='pocket'?[{label:receipt.type==='money_in'?'From':'To',value:(receipt.type==='money_in'?receipt.payer:receipt.destination)||'-'}]:[]),
      ...(receipt.merchantFees&&receipt.type==='money_in'?[
        {label:'Order total',value:formatUnits(parseUnits(receipt.merchantFees.netAmount,18)+parseUnits(receipt.merchantFees.platformFee,18)+parseUnits(receipt.merchantFees.networkFee,18),18)+' '+receipt.asset},
        {label:'Fee',value:formatUnits(parseUnits(receipt.merchantFees.platformFee,18)+parseUnits(receipt.merchantFees.networkFee,18),18)+' '+receipt.asset},
        {label:'Net proceeds',value:receipt.merchantFees.netAmount+' '+receipt.asset},
      ]:!receipt.payerFees&&!receipt.merchantFees&&receipt.feeAmount?[{label:'Fee',value:compactReceiptAmount(receipt.feeAmount,receipt.asset)+' '+receipt.asset}]:[]),
    ],
  }
  if (['marketplace-refund','marketplace-payout'].includes(receipt.source || '')) {
    const kind = receipt.source === 'marketplace-refund' ? 'Refund' : 'Withdrawal'
    return {variant:'general',badge:kind,amount:marketplaceReceiptAmount(receipt.amount)+' '+receipt.asset,timestamp:fmtTime(receipt.createdAt),reference,rows:[
      ...(receipt.marketplaceName ? [{label:'Marketplace',value:receipt.marketplaceName}] : []),
      ...(receipt.receiptAudience==='seller'||receipt.receiptAudience==='marketplace'?[{label:'Balance source',value:receipt.receiptAudience==='seller'?'Seller earnings':'Platform earnings'}]:[]),
      {label:'Network',value:network},
      {label:'From',value:receipt.payer || '-',mono:true},
      {label:'To',value:receipt.recipient || '-',mono:true},
      ...(receipt.feeAmount ? [{label:kind === 'Refund' ? 'Fee deducted' : 'Withdrawal fee',value:marketplaceReceiptAmount(receipt.feeAmount)+' '+(receipt.feeAsset || receipt.asset)}] : []),
      ...(kind==='Withdrawal'&&receipt.marketplaceDebitAmount?[{label:'Total balance debit',value:marketplaceReceiptAmount(receipt.marketplaceDebitAmount)+' USDC'}]:[]),
    ]}
  }
  if(['wallet-transfer','wallet-deposit','wallet-withdrawal'].includes(receipt.source||'')&&['money_in','money_out'].includes(receipt.type)){
    const incoming=receipt.type==='money_in'
    const narration=receipt.narration||receipt.memo||''
    const normalized=(value:string)=>currencyFirst(value).toLowerCase().replace(/\s/g,'')
    const automatic=new Set(['','Incoming','Outgoing','Transfer','Wallet transfer',receipt.title||'',receipt.asset+' received',receipt.asset+' sent',...([receipt.amount,compactReceiptAmount(receipt.amount,receipt.asset)].flatMap(value=>[value+' '+receipt.asset,value+' '+receipt.asset+' received',value+' '+receipt.asset+' sent',value+' '+receipt.asset+' received on '+network+'.',value+' '+receipt.asset+' sent on '+network+'.']))].map(normalized))
    return {variant:'general',badge:incoming?'Incoming':'Outgoing',amount,timestamp:fmtTime(receipt.createdAt),reference,rows:[
      {label:'Type',value:'Wallet payment'},
      {label:'Direction',value:incoming?'Received':'Sent'},
      {label:'Network',value:network},
      {label:'From',value:receipt.payer||'-',mono:true},
      {label:'To',value:receipt.destination&&/^0x|^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(receipt.destination)?receipt.destination:receipt.recipient||'-',mono:true},
      ...(!automatic.has(normalized(narration))?[{label:'Narration',value:narration}]:[]),
      ...(receipt.feeAmount?[{label:'Fees',value:compactReceiptAmount(receipt.feeAmount,receipt.feeAsset||receipt.asset)+' '+(receipt.feeAsset||receipt.asset)}]:[]),
    ]}
  }
  if (receipt.source === 'gift') {
    const incoming = receipt.type === 'money_in'
    const refunded = receipt.status === 'refunded' || receipt.giftState === 'refunded'
    return {
      variant: 'general',
      badge: refunded ? 'Gift refunded' : incoming ? 'Gift received' : 'Gift funded',
      amount,
      timestamp: fmtTime(receipt.createdAt),
      rows: [
        { label: 'Network', value: network },
        ...(incoming && receipt.payer ? [{ label: 'From', value: receipt.payer, mono: /^0x/.test(receipt.payer) }] : []),
        ...(!incoming && receipt.giftState === 'claimed' && receipt.giftRecipient ? [{ label: 'To', value: receipt.giftRecipient, mono: /^0x/.test(receipt.giftRecipient) }] : []),
        ...(!incoming && receipt.giftState ? [{ label: 'Gift status', value: refunded ? 'Refunded' : receipt.giftState === 'claimed' ? 'Claimed' : 'Ready to claim' }] : []),
        ...(!incoming && receipt.feeAmount ? [{ label: 'Platform fee', value: compactReceiptAmount(receipt.feeAmount) + ' USDC' }] : []),
        ...(refunded ? [{ label: 'Note', value: 'The gift amount was returned. The creation fee was not refunded.' }] : []),
      ],
      reference,
    }
  }
  if (receipt.source === 'arc-agreement') {
    const outcome = receipt.agreementStatus === 'completed'
      ? `${compactReceiptAmount(receipt.releasedAmount)} USDC released`
      : `${compactReceiptAmount(receipt.returnedAmount)} USDC returned`
    return {
      variant: 'general',
      badge: 'Arc Agreement',
      amount,
      timestamp: fmtTime(receipt.createdAt),
      rows: [
        { label: 'Agreement', value: receipt.narration || receipt.title || '-' },
        { label: 'Type', value: receipt.agreementTemplate || 'Arc agreement' },
        { label: 'Payer', value: receipt.payer || '-', mono: true },
        { label: 'Recipient', value: receipt.recipient || '-', mono: true },
        { label: 'Protected by', value: receipt.escrowAddress || receipt.destination || '-', mono: true },
        { label: 'Outcome', value: outcome },
        { label: 'Agreement ID', value: receipt.agreementId || receipt.eventId, mono: true },
      ],
      reference,
    }
  }
  if (variant === 'bills') {
    const isElectricity = type.toLowerCase().includes('electric')
    const targetLabel = receipt.targetLabel || (type.toLowerCase().includes('electric') ? 'Meter Number' : type.toLowerCase().includes('tv') ? 'Smartcard Number' : 'Phone Number')
    return {
      variant,
      badge: isElectricity ? electricityProviderBadge(receipt.providerName) : receipt.providerName || 'Utility payment',
      amount,
      timestamp: fmtTime(receipt.createdAt),
      rows: [
        { label: 'Type', value: type },
        ...(pocketLocalPayment ? [{ label: 'Network', value: network }] : []),
        ...(receipt.feeAmount ? [{ label: 'Fees', value: `${compactReceiptAmount(receipt.feeAmount, receipt.asset)} ${receipt.asset || 'USDC'}` }] : []),
        ...(receipt.paymentFunding?.length ? [{ label: 'Payment funding', value: pocketFundingRoute(receipt.paymentFunding) }] : []),
        ...(isElectricity && receipt.providerName ? [{ label: 'Provider', value: receipt.providerName }] : []),
        { label: targetLabel, value: receipt.targetValue || receipt.recipient || '-' },
        { label: 'Amount', value: amount },
        ...(localAmount ? [{ label: pocketLocalPayment ? 'Paid with' : pocketUsdc ? 'Local amount' : `Total ${receipt.asset}`, value: pocketUsdc && !pocketLocalPayment ? localAmount : `${compactReceiptAmount(receipt.amount, receipt.asset)} ${receipt.asset}` }] : []),
        ...(receipt.refundTxHash ? [{ label: 'Refund transaction', value: receipt.refundTxHash, mono: true }] : []),
        ...(receipt.status === 'refunded' ? [{ label: `${receipt.asset} returned`, value: `${compactReceiptAmount(receipt.amount, receipt.asset)} ${receipt.asset}` }] : []),
        ...(receipt.billToken ? [{ label: 'Meter Token', value: receipt.billToken.replace(/^token\s*:\s*/i, '').trim(), mono: true }] : []),
      ],
      reference,
    }
  }
  if(receipt.source==='marketplace_wallet'&&receipt.marketplaceWalletFees){
    const f=receipt.marketplaceWalletFees,display=(v:string)=>marketplaceFeeAmount(v)+' USDC'
    return {variant,badge:'Marketplace withdrawal',amount:display(f.recipientUnits),timestamp:fmtTime(receipt.createdAt),rows:[
      ...(receipt.receiptAudience==='seller'||receipt.receiptAudience==='marketplace'?[{label:'Balance source',value:receipt.receiptAudience==='seller'?'Seller earnings':'Platform earnings'}]:[]),
      {label:'Amount debited',value:display(f.debitUnits)},
      {label:'Network fee',value:display(f.networkFeeUnits)},
      {label:'Network',value:'Base'},
      {label:'Recipient',value:receipt.recipient||'-',mono:true},
      {label:'Quote reference',value:f.quoteId,mono:true},
      ...(receipt.txHash!==reference?[{label:'Transaction',value:receipt.txHash,mono:true}]:[]),
    ],reference}
  }
  if(['marketplace_bank','marketplace-bank'].includes(receipt.source||'')&&receipt.marketplaceBankFees){
    const f=receipt.marketplaceBankFees,display=(v:string)=>marketplaceFeeAmount(v)+' USDC'
    const minor=BigInt(f.ngnPaidMinor),ngn=receiptMoney((minor/100n).toString()+'.'+(minor%100n).toString().padStart(2,'0'),'NGN')
    return {variant,badge:'Marketplace withdrawal',amount:ngn,timestamp:fmtTime(receipt.createdAt),rows:[
      ...(receipt.receiptAudience==='seller'||receipt.receiptAudience==='marketplace'?[{label:'Balance source',value:receipt.receiptAudience==='seller'?'Seller earnings':'Platform earnings'}]:[]),
      {label:'Amount debited',value:display(f.debitUnits)},
      {label:'Withdrawal commission',value:display(f.chargedCommissionUnits??'0')},
      {label:'Provider fee',value:display(f.chargedProviderFeeUnits??'0')},
      {label:'Network fee',value:display(f.chargedNetworkFeeUnits??'0')},
      ...(f.exchangeRate?[{label:'Quoted exchange rate',value:f.exchangeRate+' NGN per USDC'}]:[]),
      {label:'Recipient',value:receipt.recipient||'-'},
      {label:'Quote reference',value:f.quoteId,mono:true},
      ...(receipt.txHash && receipt.txHash !== reference ? [{label:'Funding transaction',value:receipt.txHash,mono:true}] : []),
    ],reference}
  }
  const settlement = String(receipt.settlementType || '').toLowerCase()
  const isBank = receipt.source === 'bank-withdraw' || receipt.source === 'bank-receive' || receipt.source === 'bank-send' || settlement === 'instant_fiat' || settlement === 'paycrest_onramp'
  const recipient = receipt.recipient || receipt.merchantId || receipt.eventId || '-'
  const destination = receipt.destination || (isBank ? `Bank settlement · ${network}` : `${network} · ${receipt.asset}`)
  const narration = (receipt.narration || receipt.memo || '').trim()
  const automaticBankNarration = isBank && ['', '-', 'bank transfer', 'mobile money transfer', 'direct bank payout', 'bank cashout', 'xpay payment', (receipt.title || '').toLowerCase()].includes(narration.toLowerCase())
  return {
    variant,
    badge: receipt.title || (isBank ? 'Bank transfer' : 'Transfer'),
    amount,
    timestamp: fmtTime(receipt.createdAt),
    rows: [
      { label: 'Type', value: type },
        ...(receipt.paymentFunding?.length ? [{ label: 'Payment funding', value: pocketFundingRoute(receipt.paymentFunding) }] : []),
      { label: 'Network', value: network },
      { label: 'From', value: receipt.payer || '-', mono: true },
      { label: 'To', value: recipient, mono: /^0x/.test(recipient) },
      ...((/^0x[0-9a-f]{40}$/i.test(destination) ? destination.toLowerCase() === recipient.toLowerCase() : destination.trim() === recipient.trim()) ? [] : [{ label: isBank ? 'Receiver account' : 'Destination', value: destination, mono: /^0x/.test(destination) }]),
      ...(!automaticBankNarration && narration ? [{ label: 'Narration', value: narration }] : []),
      ...(localAmount ? [{ label: bankPayout ? 'Paid with' : pocketUsdc ? 'Local amount' : `Total ${receipt.asset}`, value: bankPayout || !pocketUsdc ? `${compactReceiptAmount(receipt.amount, receipt.asset)} ${receipt.asset}` : localAmount }] : []),
      ...(receipt.feeAmount ? [{ label: 'Fees', value: `${compactReceiptAmount(receipt.feeAmount, receipt.asset)} ${receipt.asset || 'USDC'}` }] : []),
      ...(receipt.source === 'bank-withdraw' && receipt.bankSettlementStatus ? [{label:'Bank delivery',value:['settled','completed','successful'].includes(receipt.bankSettlementStatus) ? 'Delivered' : ['refunded','reversed'].includes(receipt.bankSettlementStatus) ? 'Refunded' : ['refunding','reversing'].includes(receipt.bankSettlementStatus) ? 'Refund pending' : ['failed','expired','cancelled','canceled'].includes(receipt.bankSettlementStatus) ? 'Not completed' : 'Processing'}] : []),
    ],
    reference,
  }
}

export async function createPaymentReceiptImage(receipt: PaylinkReceipt) {
  const canvas = document.createElement('canvas')
  const scale = 2
  const width = 612
  const height = 792
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''
  ctx.scale(scale, scale)

  await document.fonts?.load('700 16px "Plus Jakarta Sans"').catch(() => undefined)
  const brand = paymentReceiptBrand(receipt)
  const logo = brand.imageUrl ? await loadImage(brand.imageUrl) : null
  const watermarkLogo = brand.kind === 'pocket' ? await loadImage('/brand/usdc-circle-logo.png') : null
  await drawReceiptCanvas(ctx, receipt, width, height, logo, watermarkLogo)
  return new Promise<string>((resolve) => canvas.toBlob(blob => {
    if (!blob) return resolve('')
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.readAsDataURL(blob)
  }, 'image/jpeg', 0.94))
}

export async function createPaymentReceiptPdf(receipt: PaylinkReceipt) {
  if(receipt.brandKind!=='pocket' && (receipt.source==='hosted_checkout'||receipt.settlementType==='hosted_checkout')){
    const response=await fetch(pocketApiUrl('/api/receipt?id='+encodeURIComponent(receipt.receiptId)+'&format=pdf'),{cache:'no-store',signal:AbortSignal.timeout(30000)})
    if(!response.ok)throw Error('The confirmed receipt could not be downloaded. Try again.')
    return response.blob()
  }
  const width = 612
  const height = 792
  const jpeg = await createPaymentReceiptImage(receipt)
  return createPdfWithJpeg(jpeg, width, height)
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image()
    if (/^https?:\/\//i.test(src)) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

async function drawReceiptCanvas(
  ctx: CanvasRenderingContext2D,
  receipt: PaylinkReceipt,
  width: number,
  height: number,
  logo: HTMLImageElement | null,
  watermarkLogo: HTMLImageElement | null,
) {
  const view = paymentReceiptView(receipt)
  const brand = paymentReceiptBrand(receipt)
  const sans = '"Plus Jakarta Sans", Arial, sans-serif'
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  if (brand.kind === 'pocket') {
    ctx.save()
    ctx.globalAlpha = 0.08
    for(let row=0;row<7;row++)for(let col=0;col<5;col++){
      ctx.save();ctx.translate(66+col*120,100+row*106);ctx.rotate(-Math.PI/15)
      if((row+col)%2 && watermarkLogo){ctx.filter='grayscale(1)';drawContainedImage(ctx,watermarkLogo,-16,-16,32,32)}
      else {drawPocketMark(ctx,-36,-13,26);ctx.fillStyle='#111827';ctx.font=`700 19px ${sans}`;ctx.fillText('Pocket',-8,7)}
      ctx.restore()
    }
    ctx.restore()
  }


  const wordmark = brand.kind === 'partner' && logo && logo.naturalWidth / logo.naturalHeight > 1.6
  if (wordmark) {
    drawContainedImage(ctx, logo, 52, 46, 180, 44)
  } else if (logo) {
    drawContainedImage(ctx, logo, 52, 48, 38, 38)
  } else if (brand.kind === 'pocket') {
    drawPocketMark(ctx, 52, 48, 38)
  } else if (brand.kind !== 'partner') {
    roundRect(ctx, 52, 48, 38, 38, 12, '#111827')
    ctx.fillStyle = '#ffffff'
    ctx.font = `700 11px ${sans}`
    ctx.fillText(brand.name.slice(0, 2).toUpperCase(), 62, 72)
  }

  ctx.fillStyle = '#111827'
  ctx.font = `700 17px ${sans}`
  const brandX = brand.kind === 'partner' && !logo ? 52 : 104
  if (!wordmark) ctx.fillText(clipCanvasText(ctx, brand.name, 420 - brandX), brandX, 72)
  {const tokenPath=receiptTokenLogo(receipt),tokenLogo=tokenPath?await loadImage(tokenPath):null;const icon=receiptIconKind(receipt);ctx.save();ctx.translate(408,55);ctx.strokeStyle='#374151';ctx.lineWidth=1.5;if(receipt.cashFunding){for(const path of pocketCashIconPaths)ctx.stroke(new Path2D(path))}else if(tokenLogo){ctx.drawImage(tokenLogo,0,0,24,24)}else if(icon==='wallet'){ctx.fillStyle=ctx.strokeStyle;ctx.fill(new Path2D(receiptIconPaths.wallet))}else ctx.stroke(new Path2D(receiptIconPaths[icon]));ctx.restore()}
  drawBadge(ctx, view.badge.toUpperCase(), '#f3f4f6', '#374151', 438, 54, sans)

  const outcome = paymentReceiptOutcome(receipt)
  ctx.font = `600 15px ${sans}`
  const labelWidth=ctx.measureText(outcome.label).width
  const pillWidth=labelWidth+62, pillX=306-pillWidth/2, iconX=pillX+23, iconY=145
  roundRect(ctx,pillX,125,pillWidth,40,20,'#f3f4f6')
  ctx.strokeStyle=outcome.color
  ctx.lineWidth=2
  ctx.lineCap='round'
  ctx.lineJoin='round'
  ctx.beginPath()
  if(outcome.state==='successful'){
    ctx.moveTo(iconX-6,iconY);ctx.lineTo(iconX-1,iconY+5);ctx.lineTo(iconX+7,iconY-5)
  }else if(outcome.state==='failed'){
    ctx.moveTo(iconX-5,iconY-5);ctx.lineTo(iconX+5,iconY+5);ctx.moveTo(iconX+5,iconY-5);ctx.lineTo(iconX-5,iconY+5)
  }else if(outcome.state==='reversed'){
    ctx.moveTo(iconX+6,iconY+5);ctx.lineTo(iconX+6,iconY-1);ctx.quadraticCurveTo(iconX+6,iconY-6,iconX,iconY-6);ctx.lineTo(iconX-6,iconY-6);ctx.moveTo(iconX-2,iconY-10);ctx.lineTo(iconX-6,iconY-6);ctx.lineTo(iconX-2,iconY-2)
  }else{
    ctx.arc(iconX,iconY,7,0,Math.PI*2);ctx.moveTo(iconX,iconY-4);ctx.lineTo(iconX,iconY);ctx.lineTo(iconX+4,iconY+2)
  }
  ctx.stroke()
  ctx.fillStyle='#111827'
  ctx.fillText(outcome.label,pillX+42,150)
  ctx.fillStyle='#6b7280'
  ctx.font=`500 11px ${sans}`
  ctx.fillText(view.timestamp,306-ctx.measureText(view.timestamp).width/2,185)

  ctx.fillStyle = '#111827'
  ctx.font = `700 36px ${sans}`
  if(view.amountLabel){ctx.font='14px Arial';drawText(ctx,view.amountLabel,52,218,508,18)}
  drawText(ctx, view.amount, 52, 238, 508, 42)

  ctx.strokeStyle = '#e5e7eb'
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.moveTo(52, 278)
  ctx.lineTo(560, 278)
  ctx.stroke()

  let y = 320
  for (const row of view.rows) {
    ctx.fillStyle = '#9ca3af'
    ctx.font = `600 10px ${sans}`
    ctx.fillText(row.label.toUpperCase(), 52, y)
    ctx.fillStyle = '#1f2937'
    ctx.font = row.mono ? '600 11px "Courier New", monospace' : `600 12px ${sans}`
    drawRightText(ctx, shortPdfValue(row.value || '-'), 560, y, 326)
    y += 48
  }

  ctx.strokeStyle = '#e5e7eb'
  ctx.beginPath()
  ctx.moveTo(52, y + 2)
  ctx.lineTo(560, y + 2)
  ctx.stroke()
  ctx.fillStyle = '#9ca3af'
  ctx.font = `600 10px ${sans}`
  ctx.fillText('REFERENCE ID', 52, y + 36)
  ctx.fillStyle = '#374151'
  ctx.font = '600 11px "Courier New", monospace'
  // A downloaded receipt must preserve its usable reference, not an ellipsis.
  const referenceLines = view.reference.match(/.{1,48}/g) || ['-']
  referenceLines.forEach((line, index) => drawRightText(ctx, line, 560, y + 36 + index * 15, 326))

  ctx.setLineDash([])
  ctx.fillStyle = '#9ca3af'
  ctx.font = `600 10px ${sans}`
  const footer = poweredByHashPayLink
  ctx.fillText(footer, (width - ctx.measureText(footer).width) / 2, 736)
  ctx.font = `400 9px ${sans}`
  ctx.fillText(paymentTagline, (width - ctx.measureText(paymentTagline).width) / 2, 750)
  if(brand.kind==='pocket'){
    ctx.fillStyle='#f5f5f7';ctx.fillRect(0,height-12,width,12)
    for(let x=10;x<width;x+=20){ctx.beginPath();ctx.arc(x,height-12,6,0,Math.PI*2);ctx.fill()}
  }
}

function drawContainedImage(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, width: number, height: number) {
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
  const drawWidth = image.naturalWidth * scale
  const drawHeight = image.naturalHeight * scale
  ctx.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight)
}

export function drawPocketMark(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
  ctx.save()
  ctx.beginPath()
  ctx.arc(x + size / 2, y + size / 2, size * 0.40625, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = '#111827'
  ctx.fillRect(x + size * 0.09375, y + size * 0.09375, size * 0.4921875, size * 0.8125)
  ctx.fillRect(x + size * 0.625, y + size * 0.09375, size * 0.046875, size * 0.8125)
  ctx.fillRect(x + size * 0.7109375, y + size * 0.09375, size * 0.1953125, size * 0.8125)
  ctx.restore()
}

function shortPdfValue(value: string) {
  if (!value) return '-'
  if (value.length <= 34) return value
  if (value.startsWith('0x')) return `${value.slice(0, 10)}...${value.slice(-8)}`
  return `${value.slice(0, 22)}...${value.slice(-8)}`
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + h - r)
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  ctx.lineTo(x + r, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
}

function drawBadge(ctx: CanvasRenderingContext2D, text: string, bg: string, fg: string, x: number, y: number, sans: string) {
  roundRect(ctx, x, y, 108, 26, 13, bg)
  ctx.fillStyle = fg
  ctx.font = `700 9px ${sans}`
  ctx.fillText(clipCanvasText(ctx, text, 88), x + 10, y + 17)
}

function drawMoneyText(ctx:CanvasRenderingContext2D,text:string,x:number,y:number,maxWidth:number,right=false){
 const parts=moneyParts(text);if(!parts.some(p=>p.currency))return false
 const original=ctx.font,size=Number(original.match(/([\d.]+)px/)?.[1]||12)
 const font=(small:boolean,scale=1)=>original.replace(/[\d.]+px/,((small?Math.max(10,size*.72):size)*scale)+'px')
 let width=0;for(const p of parts){ctx.font=font(!!p.currency);width+=ctx.measureText(p.text).width}
 const scale=Math.min(1,maxWidth/Math.max(1,width));let at=right?x-width*scale:x
 for(const p of parts){ctx.font=font(!!p.currency,scale);ctx.fillText(p.text,at,y);at+=ctx.measureText(p.text).width}
 ctx.font=original;return true
}

function drawRightText(ctx: CanvasRenderingContext2D, text: string, right: number, y: number, maxWidth: number) {
  if(drawMoneyText(ctx,text,right,y,maxWidth,true))return
  const clipped = clipCanvasText(ctx, text, maxWidth)
  ctx.fillText(clipped, right - ctx.measureText(clipped).width, y)
}

function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
  if(drawMoneyText(ctx,text,x,y,maxWidth))return
  let line = ''
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word
    if (ctx.measureText(next).width > maxWidth && line) {
      ctx.fillText(line, x, y)
      y += lineHeight
      line = word
    } else {
      line = next
    }
  }
  if (line) ctx.fillText(line, x, y)
}

function clipCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  if (ctx.measureText(text).width <= maxWidth) return text
  let clipped = text
  while (clipped.length > 4 && ctx.measureText(`${clipped.slice(0, -1)}...`).width > maxWidth) {
    clipped = clipped.slice(0, -1)
  }
  return `${clipped}...`
}

function createPdfWithJpeg(dataUrl: string, width: number, height: number) {
  const base64 = dataUrl.split(',')[1] ?? ''
  const binary = atob(base64)
  const imageBytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) imageBytes[i] = binary.charCodeAt(i)

  const encoder = new TextEncoder()
  const parts: BlobPart[] = []
  const offsets: number[] = [0]
  let offset = 0
  const add = (part: string | ArrayBuffer) => {
    parts.push(part)
    offset += typeof part === 'string' ? encoder.encode(part).length : part.byteLength
  }
  const start = (id: number) => {
    offsets[id] = offset
    add(`${id} 0 obj\n`)
  }
  const stream = `q\n${width} 0 0 ${height} 0 0 cm\n/Im1 Do\nQ`

  add('%PDF-1.4\n')
  start(1); add('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  start(2); add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')
  start(3); add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`)
  start(4); add(`<< /Type /XObject /Subtype /Image /Width ${width * 2} /Height ${height * 2} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${imageBytes.byteLength} >>\nstream\n`); add(imageBytes.buffer.slice(0) as ArrayBuffer); add('\nendstream\nendobj\n')
  start(5); add(`<< /Length ${encoder.encode(stream).length} >>\nstream\n${stream}\nendstream\nendobj\n`)
  const xref = offset
  add('xref\n0 6\n0000000000 65535 f \n')
  for (let i = 1; i <= 5; i += 1) add(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`)
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`)
  return new Blob(parts, { type: 'application/pdf' })
}

export function paymentReceiptOutcome(receipt: Pick<PaylinkReceipt, 'status'> & Partial<Pick<PaylinkReceipt, 'source'>>) {
  const status = String(receipt.status || '').trim().toLowerCase()
  if (status === 'declined') return { state: 'failed' as const, label: 'Declined', color: '#dc2626' }
  if (receipt.source === 'request' && ['pending','awaiting response','accepted'].includes(status)) return { state: 'pending' as const, label: status === 'accepted' ? 'Awaiting payment' : 'Awaiting response', color: '#d97706' }
  if (receipt.source === 'bills' && status === 'refund available') return { state: 'pending' as const, label: 'Refund available', color: '#d97706' }
  if (receipt.source === 'bills' && ['refunding', 'refund pending', 'refund_submitted'].includes(status)) return { state: 'pending' as const, label: 'Refunding', color: '#2563eb' }
  if (receipt.source === 'bills' && status === 'refunded') return { state: 'reversed' as const, label: 'Refunded', color: '#16a34a' }
  if (['refunded', 'reversed'].includes(status)) return { state: 'reversed' as const, label: status === 'refunded' ? 'Refunded' : 'Reversed', color: '#d97706' }
  if (['failed', 'cancelled', 'canceled', 'rejected', 'expired'].includes(status)) return { state: 'failed' as const, label: 'Failed', color: '#dc2626' }
  if (['completed', 'confirmed', 'delivered', 'paid', 'settled', 'successful', 'test complete', 'validated'].includes(status)) return { state: 'successful' as const, label: status === 'test complete' ? 'Test complete' : 'Successful', color: '#16a34a' }
  return { state: 'pending' as const, label: 'Processing', color: '#d97706' }
}

export function bankCashPaidAmount(receipt: PaylinkReceipt, label: string, value: string) {
  if (paymentReceiptBrand(receipt).kind !== 'pocket' || receipt.source !== 'bank-withdraw' || receipt.asset !== 'USDC' || !/^(Paid with|Payment amount)$/i.test(label)) return null
  return /^USDC\s+(<?[0-9,.]+)$/.exec(value)?.[1] ?? null
}
