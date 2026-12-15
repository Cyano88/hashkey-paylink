import {yearContract} from '../lib/yearContract'
import PocketCashIcon from './PocketCashIcon'
import {isCashFunding} from '../lib/pocketCashConversion'
import {pocketNativeAsset} from '../lib/pocketNativeAssets'
import { GiftIcon } from '@heroicons/react/24/outline'
import { createElement } from 'react'
import { ArrowDownToLine, ArrowUpFromLine, ArrowLeftRight, Receipt, Landmark, Store, QrCode, RequestMoney, Wallet, CreditCard, Phone, Wifi, Tv, Lightbulb, TrendingUp, CoinStack } from './PocketIcons'
import type { PocketActivityRow } from '../models/pocketActivity'
import { isOutgoingPosPurchase, isIncomingPosPayment } from '../lib/pocketPurchaseKind'
import { isPocketSwap, pocketActivityStatus } from '../lib/pocketReceipt'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import PocketWorldCashIcon from './PocketWorldCashIcon'

// Match the filled receipt artwork and monochrome treatment.
function UsdcActivityLogo({ className }: { className?: string }) {
  return createElement('img', { src: '/brand/usdc-circle-logo.png', alt: 'USDC', className: (className || '') + ' rounded-full object-contain grayscale contrast-200 dark:invert' })
}
function UsdtActivityLogo({ className }: { className?: string }) {
  return createElement('img', { src: '/brand/usdt.svg', alt: 'USDT', className: (className || '') + ' rounded-full object-contain grayscale contrast-200 dark:invert' })
}
function EurcActivityLogo({ className }: { className?: string }) {
  return createElement('img', { src: '/brand/eurc.png', alt: 'EURC', className: (className || '') + ' rounded-full object-contain grayscale contrast-200 dark:invert' })
}
export function pocketActivityIcon(row: PocketActivityRow, showFundingAsset=false) {
  if(row.source==='wallet-bridge'&&row.activityLabel==='Stock Cash funding')return UsdcActivityLogo
  if(row.source==='hosted_checkout'||row.settlementType==='hosted_checkout')return row.paymentMethod==='card'?CreditCard:row.paymentMethod==='bank_transfer'?Landmark:Wallet
  const cash=isCashFunding(row)
  if(cash&&(!showFundingAsset||!row.assetSymbol))return PocketCashIcon
  if (cash||isPocketSwap(row)) {
    const symbol=(row.assetSymbol || 'USDC').toUpperCase()
    if(cash&&symbol==='CNGN')return ({className}:{className?:string})=>createElement('span',{className:(className||'')+' inline-flex items-center justify-center font-semibold','aria-label':'cNGN'},'\u20A6')
    if(cash&&(symbol==='CELO'||symbol==='OKB'))return ({className}:{className?:string})=>createElement('img',{src:symbol==='CELO'?'/brand/celo-logo.svg':'/brand/okb.png',alt:symbol,className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    if (symbol === 'EURC') return EurcActivityLogo
    if (symbol === 'USDG') return ({className}:{className?:string})=>createElement('img',{src:'/brand/usdg.png',alt:'USDG',className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    if (symbol === 'USDE') return ({className}:{className?:string})=>createElement('img',{src:'/brand/usde.svg',alt:'USDe',className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    if (symbol === 'USDC') return UsdcActivityLogo
    if (symbol === 'USDT' || symbol === 'USDT0') return UsdtActivityLogo
    if(symbol==='BNB')return ({className}:{className?:string})=>createElement('img',{src:'/brand/bnb.svg',alt:'BNB',className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    const native=pocketNativeAsset(symbol)
    if(native)return ({className}:{className?:string})=>createElement('img',{src:native.icon,alt:native.symbol,className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    return cash?PocketCashIcon:ArrowLeftRight
  }
  const source = String(row.source || '').toLowerCase().replace(/_/g, '-')
  if (source === 'marketplace-bank') return Landmark
  if (source === 'prediction-order') {
    const asset = yearContract(row.predictionTicker)?.asset || /^(?:WX)?(BTC|ANT|NVDA|ZEC|ETH|SOL|XRP|HYPE)/i.exec(row.predictionTicker || row.memo || row.contextLabel || '')?.[1]?.toUpperCase() || 'BTC'
    return function PredictionActivityIcon({className}:{className?:string}) {
      return createElement(PocketPredictionAssetIcon, {asset, size: 36, className})
    }
  }
  if (source === 'wallet-withdrawal' && /prediction/i.test((row.contextLabel || '') + ' ' + (row.activityLabel || ''))) return PocketWorldCashIcon
  if (source.startsWith('stock-')) return TrendingUp
  if (source === 'earn-deposit' || source === 'earn-withdraw') return CoinStack
  if (source === 'gift') return GiftIcon
  if (source === 'esim') return Wifi
  if (isOutgoingPosPurchase(row)) return Store
  if (source === 'bills') return ({ airtime: Phone, data: Wifi, tv: Tv, electricity: Lightbulb })[row.billCategory!] || Receipt
  if (source === 'request' || source === 'collection') return RequestMoney
  if (source.startsWith('bank-') || row.settlementType?.toLowerCase() === 'instant_fiat') return Landmark
  if (source === 'xpay' && ['NGN','UGX'].includes(row.fiatCurrency || row.assetSymbol || '')) return Landmark
  if (isIncomingPosPayment(row) || source === 'xpay') return QrCode
  if (source === 'wallet-bridge') {
    if (row.assetSymbol?.toUpperCase() === 'EURC') return EurcActivityLogo
    if (['USDT','USDT0'].includes(row.assetSymbol?.toUpperCase() || '')) return UsdtActivityLogo
    if (!row.assetSymbol || row.assetSymbol.toUpperCase() === 'USDC') return UsdcActivityLogo
    const symbol=row.assetSymbol.toUpperCase(),native=pocketNativeAsset(symbol)
    const icon=symbol==='BNB'?'/brand/bnb.svg':symbol==='OKB'?'/brand/okb.png':symbol==='USDG'?'/brand/usdg.png':symbol==='USDE'?'/brand/usde.svg':native?.icon
    if(icon)return ({className}:{className?:string})=>createElement('img',{src:icon,alt:symbol,className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    return ArrowUpFromLine
  }
  if (source === 'wallet-swap') return row.assetSymbol?.toUpperCase() === 'EURC' ? EurcActivityLogo : ArrowLeftRight
  if (source.startsWith('wallet-') || row.settlementType?.startsWith('wallet_')) {
    if (row.assetSymbol?.toUpperCase() === 'EURC') return EurcActivityLogo
    if (!row.assetSymbol || row.assetSymbol.toUpperCase() === 'USDC') return UsdcActivityLogo
    if (['USDT','USDT0'].includes(row.assetSymbol.toUpperCase())) return UsdtActivityLogo
    const native=pocketNativeAsset(row.assetSymbol.toUpperCase())
    if(native)return ({className}:{className?:string})=>createElement('img',{src:native.icon,alt:native.symbol,className:(className||'')+' object-contain grayscale contrast-200 dark:invert'})
    return row.direction === 'in' || ['refunded', 'reversed'].includes(pocketActivityStatus(row)) ? ArrowDownToLine : ArrowUpFromLine
  }
  return CreditCard
}

export function pocketActivityShortDate(timestamp: number) {
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
