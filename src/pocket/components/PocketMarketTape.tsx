import {rememberSolRate} from '../hooks/usePredictionSolRate'
import {useEffect,useRef,useState} from 'react'
import {pocketApiUrl} from '../lib/pocketRoutes'
import {assetNames} from './PocketMarketCards'
import PocketQuoteTape from './PocketQuoteTape'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import {PocketSkeletonBar} from './PocketContentSkeletons'

type Quote={asset:string;price:number;time:number;daily:number}
const valid=(q:Quote)=>/^(BTC|SOL|ETH|HYPE|XRP|ZEC)$/.test(q?.asset)&&Number.isFinite(q.price)&&q.price>0&&
  Number.isFinite(q.daily)&&Number.isSafeInteger(q.time)&&Date.now()-q.time<60000&&q.time<=Date.now()+5000
let cache:Quote[]=[],lastRead=0
export default function PocketMarketTape({readToken,onOpen}:{readToken:()=>Promise<string|null>;onOpen:(symbol:string)=>void}){
  const token=useRef(readToken)
  token.current=readToken
  const [quotes,setQuotes]=useState(()=>cache.filter(valid))
  const [initial,init]=useState(lastRead===0)
  useEffect(()=>{
    let stopped=false,running=false,controller:AbortController|undefined
    async function refresh(){
      if(stopped||running||document.hidden)return
      if(Date.now()-lastRead<20000){setQuotes(cache.filter(valid));return}
      running=true
      controller=new AbortController()
      const timeout=setTimeout(()=>controller?.abort(),8000)
      try{
        const auth=await token.current()
        if(!auth||stopped)return
        const res=await fetch(pocketApiUrl('/api/pocket/world/preview?view=tape'),{signal:controller.signal,headers:{authorization:'Bearer '+auth},cache:'no-store'})
        if(!res.ok)return
        const data=await res.json()
        if(!stopped&&Array.isArray(data.quotes)){
          const rows=data.quotes.filter(valid)
          rememberSolRate(rows)
          if(rows.length>=2){cache=rows;lastRead=Date.now()}
        }
      }catch{/* Keep only unexpired public quotes. */}
      finally{clearTimeout(timeout);running=false;if(!stopped){setQuotes(cache.filter(valid));init(false)}}
    }
    void refresh()
    const timer=setInterval(refresh,10000)
    document.addEventListener('visibilitychange',refresh)
    return ()=>{stopped=true;controller?.abort();clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[])
  if(quotes.length<2)return initial?<div className="flex h-12 items-center"><PocketSkeletonBar className="h-4 w-full"/></div>:null
  return <section aria-label="Crypto prices and 24-hour changes">
    <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
      <span>24h change</span>
      <a href="https://www.coingecko.com/en/api?utm_source=pocket&utm_medium=referral" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 py-1">
        Data powered by
        <img alt="CoinGecko" src="/brand/CG-Lockup-2.svg" className="w-20 dark:hidden"/>
        <img alt="CoinGecko" src="/brand/CG-Lockup.svg" className="hidden w-20 dark:block"/>
      </a>
    </div>
    <PocketQuoteTape items={quotes.map(q=>({asset:{symbol:q.asset,name:assetNames[q.asset]},price:q.price.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:q.price<10?4:2}),change:q.daily}))}
      icon={asset=><PocketPredictionAssetIcon asset={asset.symbol} size={24}/>} onOpen={asset=>onOpen(asset.symbol)}/>
  </section>
}
