import {MoneyText} from '../../components/MoneyText'
import PocketLocalEquivalent from './PocketLocalEquivalent'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketAmountShimmer from './PocketAmountShimmer'
import type { ReactNode } from 'react'

/** The same amount and details layout used by Pocket's bank confirmation. */
export default function PocketConfirmationDetails({ amount, amountIcon, equivalent, rows, localAmountPrimary = false, equivalentLoading = false, requireFreshEquivalent = false }: { amount: string; amountIcon?: ReactNode; equivalent?: string; rows: Array<[string, ReactNode]>; localAmountPrimary?: boolean; equivalentLoading?: boolean; requireFreshEquivalent?: boolean }) {
  const fiatFirst = !localAmountPrimary && /^(NGN|UGX|USh|\u20a6)\s?/.test(amount) && /(?:^USD[CT]\s|USD[CT]$)/.test(equivalent || '')
  const primary = fiatFirst ? equivalent! : amount
  const assetAmount = /^(USDC|USDT)\s+(.+)$/.exec(primary)
  const usdc = assetAmount ? Number(assetAmount[2].replace(/[^0-9.]/g, '')) : /(?:^USD[CT]\s|USD[CT]$)/.test(primary) ? Number(primary.replace(/[^0-9.]/g, '')) : NaN
  return <>
    <div className="mb-6 text-center"><h2 className="text-2xl font-bold">{amountIcon && assetAmount ? <span className="inline-flex items-center justify-center gap-2">{amountIcon}<MoneyText>{assetAmount[2]}</MoneyText></span> : <MoneyText>{primary}</MoneyText>}</h2>{Number.isFinite(usdc) ? <PocketLocalEquivalent amount={usdc} asset={/(?:^USDT\s|USDT$)/.test(primary) ? 'USDT' : 'USDC'} requireFresh={requireFreshEquivalent} /> : equivalent && !fiatFirst ? <p className="mt-1 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400"><MoneyText>{equivalent}</MoneyText></p> : equivalentLoading ? <PocketAmountShimmer label="Updating payment estimate" className="mt-2" /> : null}</div>
    <PocketTransactionDetails rows={rows} />
  </>
}
