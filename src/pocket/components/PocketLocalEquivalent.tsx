import {MoneyText} from '../../components/MoneyText'
import PocketAmountShimmer from './PocketAmountShimmer'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import { localCurrencyAmount } from '../lib/pocketDisplayCurrency'
export default function PocketLocalEquivalent({ amount, asset = 'USDC', recordedAmount, recordedCurrency = 'NGN', className = 'mt-1 text-xs font-medium tabular-nums text-gray-500 dark:text-gray-400', requireFresh = false }: { amount: number; asset?: 'USDC' | 'USDT'; recordedAmount?: string; recordedCurrency?: 'NGN' | 'UGX'; className?: string; requireFresh?: boolean }) {
 const currency = usePocketDisplayCurrency()
 const hasRecordedAmount = !!recordedAmount && Number.isFinite(Number(recordedAmount)) && Number(recordedAmount) > 0
 const fx = usePocketFxQuote(1, currency !== 'USDC' && !hasRecordedAmount && Number.isFinite(amount) && amount > 0, currency === 'UGX' ? 'UGX' : 'NGN', !requireFresh, asset)
 if (currency === 'USDC') return null
 if (!hasRecordedAmount && (!Number.isFinite(amount) || amount <= 0 || (!requireFresh && !fx.quote && !fx.loading))) return null
 return <span className={'block min-h-4 leading-4 ' + className}>
   {hasRecordedAmount ? <MoneyText>{localCurrencyAmount(Number(recordedAmount), recordedCurrency)}</MoneyText> : fx.quote ? <MoneyText>{'~ '+localCurrencyAmount(amount * fx.quote.rate, currency)}</MoneyText> : fx.loading ? <PocketAmountShimmer label="Loading local equivalent" /> : requireFresh ? `${currency} equivalent unavailable` : <PocketAmountShimmer label="Loading local equivalent" />}
 </span>
}
