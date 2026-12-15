import {pocketAssetIcon} from './pocketAssetIcon'
import {formatPocketCashReviewAmount} from '../lib/pocketAmountDisplay'
import PocketAmountShimmer from './PocketAmountShimmer'

export function TokenQuantity({symbol,amount}:{symbol:string;amount:string}){
 // Preserve the quoted native asset precision without converting through a float.
 const native = /^(ETH|SOL|BNB|CELO|OKB)$/i.test(symbol)
 const value = native && /^\d+(?:\.\d+)?$/.test(amount)
   ? amount.replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')
   : formatPocketCashReviewAmount(amount,symbol)
 return <span data-cash-token className="inline-flex max-w-full items-center justify-end gap-1.5 align-middle tabular-nums">
   <span aria-hidden="true" className="shrink-0">{pocketAssetIcon(symbol)}</span>
   <span className="sr-only">{symbol} </span><span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
 </span>
}

/** Cash is the credit. The wallet asset and fee are separately quoted debits. */
export default function PocketCashReviewAmount({amount,equivalent,loading}:{amount:string;equivalent?:string;loading:boolean}){
 return <span data-cash-headline className="flex flex-col items-center gap-1">
   <span className="text-sm font-medium">Estimated cash</span>
   <TokenQuantity symbol="USDC" amount={amount}/>
   {equivalent && !equivalent.startsWith('$') ? <span className="text-sm font-medium tabular-nums">{equivalent}</span> :
    !equivalent && loading ? <PocketAmountShimmer label="Updating cash equivalent"/> : null}
 </span>
}
