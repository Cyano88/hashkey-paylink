import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { EVM_BUSINESS_REVENUE,SOLANA_BUSINESS_REVENUE,paymentFeeBreakdown, checkoutFeeBps, validateFeeRouting, type CheckoutRouting } from '../src/lib/platformFees.js'
export type PaymentFeeQuote = CheckoutRouting & {
  version: 1; id: string; checkoutId?: string; purpose?: 'payment' | 'wallet-send'; asset?: 'USDC' | 'USDT'; chain: string; walletId: string; walletAddress: string; recipient: string
  amountUnits: string; platformFeeUnits: string; networkFeeUnits: string; treasuryUnits: string
  recipientUnits: string; totalUnits: string; feeBps: number; mode: 'gross' | 'net'
  issuedAt: number; expiresAt: number; exemption: 'none' | 'verified-payout'
}
export type PaymentFeeBinding = Pick<PaymentFeeQuote, 'checkoutId' | 'purpose' | 'asset' | 'chain' | 'walletId' | 'walletAddress' | 'recipient' | 'amountUnits' | 'mode'>
function secret() { const key = process.env.POCKET_SWAP_QUOTE_SECRET || ''; if (key.length < 32) throw new Error('Payment quote signing is not configured.'); return key }
function signature(payload: string, key: string) { return createHmac('sha256', key).update('hashpaylink:payment-fee:v1:').update(payload).digest() }
// The checkout adapter must validate the merchant before opting into business routing.
export function checkoutRouting(binding:PaymentFeeBinding,merchant:boolean,exempt=false):CheckoutRouting{
  if(!merchant||exempt||binding.purpose==='wallet-send'||!binding.checkoutId||!/^(chk_|pos_).+/.test(binding.checkoutId))return {feeRoutingVersion:2}
  const revenue=binding.chain==='solana'?SOLANA_BUSINESS_REVENUE:EVM_BUSINESS_REVENUE.toLowerCase()
  if([binding.walletAddress,binding.recipient].some(address=>(binding.chain==='solana'?address:address.toLowerCase())===revenue))throw Error('Business revenue must be separate from checkout participants.')
  return {feeRoutingVersion:2,businessRevenueVersion:1}
}
export function createPaymentFeeQuote(binding: PaymentFeeBinding, networkFeeUnits: bigint, exempt = false, now = Date.now(), key = secret(), merchant = false) {
  if (!/^\d{1,78}$/.test(binding.amountUnits)) throw new Error('Invalid payment amount.')
  if (!['USDC','USDT'].includes(binding.asset ?? 'USDC')) throw new Error('Unsupported payment asset.')
  const routing=checkoutRouting(binding,merchant,exempt)
  const amounts = paymentFeeBreakdown(BigInt(binding.amountUnits), networkFeeUnits, binding.mode, exempt || binding.purpose === 'wallet-send', routing)
  const quote: PaymentFeeQuote = { ...binding, ...routing, walletAddress: (binding.chain === 'solana' ? binding.walletAddress : binding.walletAddress.toLowerCase()), recipient: (binding.chain === 'solana' ? binding.recipient : binding.recipient.toLowerCase()), version: 1, id: randomUUID(), platformFeeUnits: amounts.platformFee.toString(), networkFeeUnits: amounts.networkFee.toString(), treasuryUnits: amounts.treasury.toString(), recipientUnits: amounts.recipient.toString(), totalUnits: amounts.total.toString(), feeBps: exempt || binding.purpose === 'wallet-send' ? 0 : checkoutFeeBps(routing), issuedAt: now, expiresAt: now + 120_000, exemption: exempt ? 'verified-payout' : 'none' }
  if(!routing.businessRevenueVersion)delete quote.businessRevenueVersion
  const payload = Buffer.from(JSON.stringify(quote)).toString('base64url')
  return { quote, token: payload + '.' + signature(payload, key).toString('base64url') }
}
export function verifyPaymentFeeQuote(token: string, binding: PaymentFeeBinding, now = Date.now(), key = secret()): PaymentFeeQuote {
  if (typeof token !== 'string' || token.length > 5000) throw new Error('Refresh the payment quote.')
  const [payload, mac, extra] = token.split('.')
  if (!payload || !mac || extra) throw new Error('Refresh the payment quote.')
  const actual = Buffer.from(mac, 'base64url'), expected = signature(payload, key)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error('Invalid payment quote.')
  const quote = JSON.parse(Buffer.from(payload, 'base64url').toString()) as PaymentFeeQuote
  validateFeeRouting(quote)
  if(quote.businessRevenueVersion!==undefined&&checkoutRouting(binding,true,quote.exemption!=='none').businessRevenueVersion!==quote.businessRevenueVersion)throw Error('Invalid business quote.')
  if (quote.version !== 1 || !Number.isSafeInteger(quote.issuedAt) || quote.expiresAt <= quote.issuedAt || !Number.isSafeInteger(quote.expiresAt) || quote.expiresAt <= now || quote.issuedAt > now + 5000 || quote.expiresAt - quote.issuedAt > 120_000) throw new Error('Payment quote expired. Review the refreshed fees.')
  if (quote.checkoutId !== binding.checkoutId) throw new Error('Checkout changed. Refresh the quote.')
  if ((quote.purpose ?? 'payment') !== (binding.purpose ?? 'payment')) throw new Error('Payment purpose changed. Refresh the quote.')
  if ((quote.asset ?? 'USDC') !== (binding.asset ?? 'USDC')) throw new Error('Payment asset changed. Refresh the quote.')
  for (const k of ['chain','walletId','amountUnits','mode'] as const) if (quote[k] !== binding[k]) throw new Error('Payment details changed. Refresh the quote.')
  if (quote.walletAddress !== (binding.chain === 'solana' ? binding.walletAddress : binding.walletAddress.toLowerCase()) || quote.recipient !== (binding.chain === 'solana' ? binding.recipient : binding.recipient.toLowerCase())) throw new Error('Payment details changed. Refresh the quote.')
  if (!['none', 'verified-payout'].includes(quote.exemption) || !['gross', 'net'].includes(quote.mode)) throw new Error('Invalid payment quote.')
  if (!['USDC','USDT'].includes(binding.asset ?? 'USDC')) throw new Error('Unsupported payment asset.')
  const amounts = paymentFeeBreakdown(BigInt(quote.amountUnits), BigInt(quote.networkFeeUnits), quote.mode, quote.exemption === 'verified-payout' || quote.purpose === 'wallet-send',quote)
  if (quote.feeBps !== (quote.exemption === 'verified-payout' || quote.purpose === 'wallet-send' ? 0 : checkoutFeeBps(quote))) throw new Error('Invalid payment quote.')
  for (const field of ['platformFee', 'networkFee', 'treasury', 'recipient', 'total'] as const) if (quote[(field + 'Units') as keyof PaymentFeeQuote] !== amounts[field].toString()) throw new Error('Invalid payment quote.')
  return quote
}
