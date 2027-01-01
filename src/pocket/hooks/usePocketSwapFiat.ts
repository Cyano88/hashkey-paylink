import {usePocketSelectorValuation} from '../components/PocketSelectorValuation'
import {formatSwapOutputUsd,swapTokenUsdPrice} from '../lib/pocketSwapUsd'
/** Display only. Route prices can value assets even when the wallet holds none. */
export default function usePocketSwapFiat(preferredCurrency=false){
 const valuation=usePocketSelectorValuation()
 return (network:string,asset:string,amount:string,price?:number)=>{
  const quantity=Number(amount||'0'),unit=swapTokenUsdPrice(price)
  if(!Number.isFinite(quantity)||quantity<0)return
  if(valuation){
   if(quantity===0)return valuation('', 'USDC',0,undefined,preferredCurrency)
   if(unit&&Number.isFinite(quantity*unit))return valuation('', 'USDC',quantity*unit,undefined,preferredCurrency)
   return valuation(network,asset,quantity,undefined,preferredCurrency)
  }
  return formatSwapOutputUsd(amount,unit)
 }
}
