import {currencyFirst} from '../../lib/moneyPresentation'
import { pocketActivityStatus } from './pocketReceipt'
import {marketplaceFeeAmount} from '../../lib/marketplaceFeeDisplay'
import type { PocketActivityRow } from '../models/pocketActivity'
import { formatPocketDisplayAmount } from './pocketMoney'
import { formatStockQuantity } from './pocketStockDisplay'

/** Recorded local payments use their original settlement amount, never a live conversion. */
export function pocketActivityAmount(row:Parameters<typeof rawPocketActivityAmount>[0]):string{return currencyFirst(rawPocketActivityAmount(row))}
function rawPocketActivityAmount(row: Pick<PocketActivityRow, 'source' | 'amountNgn' | 'fiatCurrency' | 'amount' | 'assetSymbol' | 'paycrestStatus' | 'refundAmount' | 'refundAsset' | 'payerFees' | 'direction' | 'contextLabel' | 'activityLabel'>): string {
  if(row.source==='prediction-order')return '$'+formatPocketDisplayAmount(row.amount)
  if(row.source==='wallet-withdrawal'&&/prediction/i.test((row.contextLabel||'')+' '+(row.activityLabel||'')))return '$'+formatPocketDisplayAmount(row.amount)
  if(row.direction==='out'&&row.payerFees)return marketplaceFeeAmount(row.payerFees.totalUnits)+' USDC'
  if(row.source==='wallet-bridge'&&['refunded','reversed'].includes(row.paycrestStatus||'')&&row.refundAmount&&row.refundAsset)return row.refundAmount+' '+row.refundAsset
  const local = row.amountNgn !== undefined && row.amountNgn !== '' && Number.isFinite(Number(row.amountNgn))
  if (local && (row.source === 'bills' || row.source?.startsWith('bank-') || row.source === 'xpay' || !row.amount || !Number.isFinite(Number(row.amount)))) {
    return (row.fiatCurrency || 'NGN') + ' ' + Number(row.amountNgn).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }
  if (row.source === 'wallet-swap' && (!row.amount || !Number.isFinite(Number(row.amount)))) return 'Swap'
  const asset = row.assetSymbol || 'USDC'
  return (['USDC','USDT'].includes(asset.toUpperCase()) ? formatPocketDisplayAmount(row.amount) : formatStockQuantity(row.amount)) + ' ' + asset
}

export function pocketActivityTitle(row: PocketActivityRow): string {
  if (row.source === 'wallet-withdrawal' && /prediction/i.test((row.contextLabel || '')+' '+(row.activityLabel || ''))) return 'Cash withdrawal'
  if (row.source === 'prediction-order') return row.contextLabel || 'Prediction market'
  if(row.settlementType==='hosted_checkout')return 'Web payment'
  if (row.source === 'esim') return row.contextLabel || 'Travel data'
  if (row.source === 'bills') {
    const kind = ({airtime:'airtime',data:'data',tv:'TV',electricity:'electricity'})[row.billCategory!] || 'Bill payment'
    const provider = (row.billProvider || '').trim().replace(/\s+(?:airtime(?:\s+VTU)?|data|subscription|payment)$/i, '')
    return provider || kind.charAt(0).toUpperCase() + kind.slice(1)
  }
  if (row.source?.startsWith('bank-') || row.settlementType?.toLowerCase() === 'instant_fiat') return row.accountName?.trim() || row.recipient?.trim() || 'Bank transfer'
  if (['wallet-deposit','wallet-withdrawal','wallet-bridge','wallet-swap','gift','request','collection'].includes(row.source || '')) return row.assetSymbol || 'USDC'
  return row.contextLabel || row.activityLabel || row.assetSymbol || 'USDC'
}

export function pocketActivityAction(row: PocketActivityRow): string {
  if (row.source === 'prediction-order') {
    const status=pocketActivityStatus(row)
    const completed=['completed','confirmed','successful','success'].includes(status)
    const failed=['failed','cancelled','rejected','expired','not_submitted'].includes(status)
    if (row.activityLabel === 'Prediction sale') return completed ? 'Position sold' : failed ? 'Sale failed' : 'Selling'
    if (['settled','won','lost'].includes(status)) return 'Settled'
    return completed ? 'Placed' : failed ? 'Not placed' : 'Submitted'
  }
  if (row.source === 'esim') return 'eSIM'
  if (row.source?.startsWith('bank-') || row.settlementType?.toLowerCase() === 'instant_fiat') return 'Bank transfer'
  if (row.source === 'bills') return ({airtime:'Airtime',data:'Data',tv:'TV',electricity:'Electricity'}[row.billCategory!] || 'Bill payment')
  if (row.source === 'wallet-bridge') return 'Bridge'
  if (row.source === 'wallet-swap') return 'Swap'
  if (row.source === 'wallet-deposit') return 'Received'
  if (row.source === 'wallet-withdrawal') return /prediction/i.test((row.contextLabel || '')+' '+(row.activityLabel || '')) ? 'Withdrawn' : 'Sent'
  if (row.source === 'gift') return pocketActivityStatus(row) === 'refunded' ? 'Gift refunded' : row.direction === 'in' ? 'Gift received' : 'Gift sent'
  if (row.source === 'request' || row.source === 'collection') return 'Request payment'
  if(row.settlementType==='hosted_checkout')return row.direction==='in'?'Received':'Sent'
  if (['xpay','purchase','app-pay','pos','ngpos'].includes(row.source || '')) return row.direction === 'in' ? 'Payment received' : 'Payment'
  return row.direction === 'in' ? 'Received' : 'Sent'
}

export function pocketActivitySignedAmount(row: PocketActivityRow): string {
  const amount = pocketActivityAmount(row)
  if (row.source === 'wallet-bridge' || row.source === 'wallet-swap') return amount
  if(row.source==='prediction-order'&&['failed','cancelled','rejected','expired','not_submitted'].includes(pocketActivityStatus(row)))return row.activityLabel==='Prediction sale'?'Not sold':amount
  const incoming = row.direction === 'in' || ['refunded','reversed'].includes(pocketActivityStatus(row))
  return (incoming ? '+' : '\u2212') + amount
}

/** Only confirmed credits receive success colour; refunds and internal moves stay neutral. */
export function pocketActivityIsCompletedIncoming(row: PocketActivityRow): boolean {
  return row.direction === 'in' && !['wallet-bridge','wallet-swap'].includes(row.source || '') &&
    ['completed','confirmed','delivered','paid','settled','successful','validated'].includes(pocketActivityStatus(row))
}

export function pocketActivityVisibleStatus(row: PocketActivityRow): string {
  if (row.source === 'prediction-order' || (row.source === 'wallet-withdrawal' && /prediction/i.test((row.contextLabel || '')+' '+(row.activityLabel || '')))) return ''
  const status = pocketActivityStatus(row)
  if (status === 'awaiting_approval') return 'Approval required'
  if (status === 'needs_review') return 'Checking status'
  if (status === 'failed' && row.source === 'wallet-bridge') return 'Bridge failed'
  if (status === 'failed' && row.source === 'wallet-swap') return 'Swap failed'
  if (['pending','processing','submitted','started','accepted'].includes(status)) return 'Processing'
  return ['completed','confirmed','delivered','paid','settled','successful','validated','test complete'].includes(status) ? '' : status.replace(/_/g, ' ')
}

/** A bill keeps its identity when its transaction/provider reference arrives. */
export function currentPocketActivityRow(selected: PocketActivityRow | null, rows: PocketActivityRow[]): PocketActivityRow | null {
  if (!selected) return null
  return rows.find(row => {
    if (row.source !== selected.source || row.chain !== selected.chain) return false
    const bank = row.source?.startsWith('bank-') || row.settlementType?.toLowerCase() === 'instant_fiat'
    const refs = [selected.providerReference, selected.bankOrderId].filter(Boolean)
    if (bank && refs.some(ref => ref === row.providerReference || ref === row.bankOrderId)) return true
    return row.eventId === selected.eventId && (['bills', 'request', 'xpay', 'esim'].includes(row.source || '') || row.txHash === selected.txHash)
  }) ?? selected
}
