import {formatPocketDollarAmount} from '../lib/pocketMoney'
import PocketAmountShimmer from './PocketAmountShimmer'
import usePocketDisplayCurrency from '../hooks/usePocketDisplayCurrency'
import usePocketFxQuote from '../hooks/usePocketFxQuote'
import {formatPocketFiatAmount} from '../lib/pocketDisplayCurrency'
/** Display-only valuation; never used to calculate a transfer or its fee. */
export default function PocketAssetFiatValue({usd,usdOnly=false,loading=false,className='mt-1 block text-right text-xs font-normal text-gray-500 dark:text-gray-400'}:{usd:number|null;usdOnly?:boolean;loading?:boolean;className?:string}){
 const currency=usePocketDisplayCurrency(),valid=usd!==null&&Number.isFinite(usd)&&usd>=0
 const fx=usePocketFxQuote(1,!usdOnly&&currency!=='USDC'&&valid&&(usd??0)>0,currency==='UGX'?'UGX':'NGN',true,'USDC')
 const value=valid?(currency==='USDC'?usd:usd===0?0:fx.quote?usd!*fx.quote.rate:null):null
 if(usdOnly)return <span className={className}>{valid?<>{'\u2248'} ${formatPocketDollarAmount(usd!)}</>:loading?<PocketAmountShimmer label="Updating value"/>:null}</span>
 return <span className={className}>{value===null?(loading||fx.loading?<PocketAmountShimmer label="Updating value"/>:'Value unavailable'):<>~ {formatPocketFiatAmount(value,currency==='USDC'?'USD':currency)}</>}</span>
}
