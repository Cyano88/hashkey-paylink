import PocketAmountShimmer from './PocketAmountShimmer'
import {TokenQuantity} from './PocketCashReviewAmount'
import {MoneyAmount} from '../../components/MoneyText'
import {formatPocketSwapAmount} from '../lib/pocketSwapDisplay'
import usePocketSwapFiat from '../hooks/usePocketSwapFiat'

export default function PocketSwapPaidWith({amount,symbol,price,network='',suffix='',compact=false,equivalentOverride,equivalentLoading=false}:{equivalentOverride?:string;equivalentLoading?:boolean;amount:string;symbol:string;price?:number;network?:string;suffix?:string;compact?:boolean}){
 const fiat=usePocketSwapFiat(true),equivalent=equivalentOverride??fiat(network,symbol,amount,price)
 const formatted=formatPocketSwapAmount(amount,symbol)
 return <><span>{compact?<TokenQuantity symbol={symbol} amount={amount}/>:<MoneyAmount currency={symbol} amount={formatted}/>}{suffix}</span>{(compact||equivalent)&&<span data-equivalent-slot className="mt-1 block min-h-4 text-xs font-normal tabular-nums leading-4 text-gray-500 dark:text-gray-400">{equivalentLoading?<PocketAmountShimmer label="Updating equivalent"/>:equivalent}</span>}</>
}
