import PocketCashIcon from './PocketCashIcon'
import {CreditCard} from './PocketIcons'
import type {ReactNode} from 'react'
import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketBottomSheet from './PocketBottomSheet'

const balanceIconClass='flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gray-200 dark:bg-white/20 [&>svg]:h-7 [&>svg]:w-7'

export type PocketAssetHolding = {
  id: string
  symbol: string
  icon: string
  network: string
  networkIcon: string
  quantity: number
  valueUsd: number | null
  known: boolean
  stale?: boolean
  valueLoading?: boolean
}

export default function PocketAssetsSheet({ holdings, cash, formatValue, total, lastKnownTotal, complete, visible, unavailable = false, onClose }: {
  cash?:number|null; formatValue:(usd:number)=>ReactNode; holdings: PocketAssetHolding[]; total: number; lastKnownTotal?:number|null; complete: boolean; visible: boolean; unavailable?: boolean; onClose: () => void
}) {
  const assets = holdings.filter(row => cash===undefined || row.id!=='USDC:base')
  const held = assets.filter(row => row.known && row.quantity > 0).sort((a,b) =>
    (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || a.id.localeCompare(b.id))
  const confirmedEmpty = complete && !unavailable && assets.every(row => row.known && !row.stale && row.quantity === 0)
  const amount=(value:number)=>visible?formatValue(value):'****'
  return <PocketBottomSheet title="Your assets" onClose={onClose}>
    <div className="mb-3 shrink-0 px-10 text-center">
      <h2 className="text-sm font-semibold">Your assets</h2>
      <p className="mt-1 text-sm tabular-nums text-gray-500 dark:text-gray-400">{!visible ? amount(total) : complete ? amount(total) : lastKnownTotal!=null ? amount(lastKnownTotal) : unavailable ? 'Balance unavailable' : <PocketAmountShimmer label="Updating total balance" />}</p>
    </div>
    <ul data-sheet-scroll aria-label="Asset balances" tabIndex={0} className="min-h-0 overflow-y-auto overscroll-contain outline-none">
      {cash!==undefined&&<li className="flex min-h-14 items-center gap-3">
        <span className={balanceIconClass}><PocketCashIcon/></span>
        <span className="flex-1 text-sm font-semibold">Cash balance</span>
        <span className="text-right text-sm font-medium tabular-nums">{!visible?'****':cash!=null?amount(cash):unavailable?'Balance unavailable':<PocketAmountShimmer label="Updating cash balance"/>}</span>
      </li>}
      <li className="flex min-h-14 items-center gap-3">
        <span className={balanceIconClass}><CreditCard/></span>
        <span className="flex-1 text-sm font-semibold">Card balance</span>
        <span className="text-xs text-gray-500 dark:text-gray-400">Coming soon</span>
      </li>
      {held.map(row => <li key={row.id} className="flex min-h-14 items-center gap-3">
        <span className="relative h-9 w-9 shrink-0">
          {row.symbol==='cNGN'?<span className="flex h-9 w-9 items-center justify-center rounded-full bg-gray-900 text-white dark:bg-white dark:text-gray-900">{String.fromCharCode(8358)}</span>:<img src={row.icon} alt="" className={'h-9 w-9 rounded-full ' + (row.id.startsWith('stock:') ? 'object-contain' : 'object-cover grayscale contrast-200 dark:invert')} />}
          <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center overflow-hidden rounded-full border-2 border-white bg-white dark:border-[#121212] dark:bg-[#121212]"><img src={row.networkIcon} alt="" className={'h-full w-full grayscale contrast-200 ' + (row.network.includes('X Layer') ? 'object-contain dark:invert' : 'object-cover')} /></span>
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{row.symbol}{row.id.startsWith('earn:')?' \u00b7 Earn':''}<span className="sr-only"> on {row.network}</span></p>
          <p className="text-xs tabular-nums text-gray-500 dark:text-gray-400">{visible ? formatPocketAssetAmount(row.quantity,row.symbol) : '****'}</p>
        </div>
        <div className="shrink-0 text-right text-sm font-medium tabular-nums">{!visible ? '****' : row.valueUsd == null ? row.valueLoading ? <PocketAmountShimmer label={'Updating ' + row.symbol + ' value'} /> : 'Unavailable' : amount(row.valueUsd)}</div>
      </li>)}
      {held.length>0 && !complete && !unavailable && holdings.some(row => !row.known) && <li className="py-4"><PocketAmountShimmer label="Updating asset balances" /></li>}
      {held.length===0 && <li className="py-6 text-center text-sm text-gray-500 dark:text-gray-400">
        {confirmedEmpty ? 'No assets held yet' : unavailable || complete ? 'Balances unavailable' : <PocketAmountShimmer label="Updating asset balances" />}
      </li>}
    </ul>
  </PocketBottomSheet>
}
