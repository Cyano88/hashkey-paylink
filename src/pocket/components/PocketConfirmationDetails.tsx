import {pocketAssetIcon} from './pocketAssetIcon'
import {MoneyText} from '../../components/MoneyText'
import PocketLocalEquivalent from './PocketLocalEquivalent'
import PocketTransactionDetails from './PocketTransactionDetails'
import PocketAmountShimmer from './PocketAmountShimmer'
import type { ReactNode } from 'react'

/** The same amount and details layout used by Pocket's bank confirmation. */
export default function PocketConfirmationDetails({ conversionAsset, amount, amountContent, equivalent, equivalentContent, rows, localAmountPrimary = false, equivalentLoading = false, amountLoading = false, preferEquivalent = false }: { conversionAsset?:string; amount: string; amountContent?: ReactNode; equivalent?: string; equivalentContent?: ReactNode; rows: Array<[string, ReactNode]>; localAmountPrimary?: boolean; equivalentLoading?: boolean; amountLoading?: boolean; preferEquivalent?: boolean }) {
  const fiatFirst = !localAmountPrimary && /^(NGN|UGX|USh|\u20a6)\s?/.test(amount) && /(?:^USD[CT]\s|USD[CT]$)/.test(equivalent || '')
  const primary = fiatFirst ? equivalent! : amount
  const usdc = /(?:^USD[CT]\s|USD[CT]$)/.test(primary) ? Number(primary.replace(/[^0-9.]/g, '')) : NaN
  return <>
    <div className="mb-6 text-center"><h2 className="text-2xl font-bold">{amountLoading ? <span style={{height:32,display:'flex',alignItems:'center',justifyContent:'center'}}><PocketAmountShimmer label="Updating payment amount"/></span> : amountContent??(conversionAsset ? <span className="inline-flex items-center justify-center gap-2"><span aria-hidden="true">{pocketAssetIcon(conversionAsset)}</span><span className="sr-only">{conversionAsset} </span><span className="tabular-nums">{primary.endsWith(' '+conversionAsset)?primary.slice(0,-conversionAsset.length-1):primary}</span></span> : <MoneyText>{primary}</MoneyText>)}</h2>{equivalentContent ?? (!preferEquivalent && Number.isFinite(usdc) ? <PocketLocalEquivalent amount={usdc} asset={/(?:^USDT\s|USDT$)/.test(primary) ? 'USDT' : 'USDC'} /> : (equivalent && !fiatFirst || equivalentLoading) ? <p className="mt-1 flex min-h-4 items-center justify-center text-xs font-medium tabular-nums leading-4 text-gray-500 dark:text-gray-400">{equivalent && !fiatFirst ? <MoneyText>{equivalent}</MoneyText> : <PocketAmountShimmer label="Updating payment estimate" />}</p> : null)}</div>
    <PocketTransactionDetails rows={rows} />
  </>
}
