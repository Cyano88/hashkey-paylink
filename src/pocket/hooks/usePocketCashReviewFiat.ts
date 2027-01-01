import usePocketDisplayCurrency from './usePocketDisplayCurrency'
import usePocketFxQuote from './usePocketFxQuote'
import {pocketCashDisplay} from '../lib/pocketCashDisplay'

/** One display-rate subscription for the whole review. */
export default function usePocketCashReviewFiat(enabled:boolean){
 const currency=usePocketDisplayCurrency()
 const fx=usePocketFxQuote(1,enabled&&currency!=='USDC',currency==='UGX'?'UGX':'NGN',false,'USDC')
 function equivalent(amount:string,symbol:string,price?:number){
  const unit=price??(symbol==='USDC'||symbol==='USDT'?1:undefined)
  if(!unit||unit<=0||!Number.isFinite(unit)||!amount.trim())return undefined
  return pocketCashDisplay(Number(amount)*unit,currency,fx.quote)??undefined
 }
 return {equivalent,loading:enabled&&fx.loading}
}
