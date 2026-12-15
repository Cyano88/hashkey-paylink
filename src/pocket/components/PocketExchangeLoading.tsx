import PocketExchangeLayout from './PocketExchangeLayout'
import PocketNetworkMark from './PocketNetworkMark'
import PocketAmountShimmer from './PocketAmountShimmer'
import PocketAmountKeypad from './PocketAmountKeypad'


export default function PocketExchangeLoading({error,source,destination,from,to}:{error?:string;source:string;destination:string;from:string;to:string}){
  const networkName=(v:string)=>({bsc:"BNB Chain",xlayer:"X Layer"}[v] || v.charAt(0).toUpperCase()+v.slice(1))
  return <section aria-label="Bridge" className="pocket-keypad-layout">
    <div className="pocket-keypad-fields space-y-5">
      <PocketExchangeLayout
        source={<span className="inline-flex items-center gap-2" aria-label={from+' on '+networkName(source)}><PocketNetworkMark network={source} inline/>{from}</span>}
        destination={<span className="inline-flex items-center gap-2" aria-label={to+' on '+networkName(destination)}><PocketNetworkMark network={destination} inline/>{to}</span>}
        available={error?null:<PocketAmountShimmer label="Loading available balance"/>}
        amount="" amountLabel="Swap amount" onAmount={()=>{}} disabled
      />
    </div>
    <div className="pocket-keypad-dock space-y-2">
      {error&&<p role="status" className="text-center text-xs text-gray-500">{error}</p>}
      <button type="button" disabled className="pocket-cta-primary w-full">Continue</button>
      <PocketAmountKeypad value="" disabled onChange={()=>{}} presets={{disabled:true,busy:false,error:'',clearError:()=>{},select:()=>{}}}/>
    </div>
  </section>
}
