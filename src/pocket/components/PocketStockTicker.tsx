import {useEffect} from 'react'
import {PocketSkeletonBar} from './PocketContentSkeletons'
import PocketQuoteTape from './PocketQuoteTape'
type Asset={name:string;symbol:string;icon:string;address:string}
type Item={asset:Asset;price:string;change:number;fetchedAt:number}

// Public quotes for display only. Never use this snapshot for trade execution.
let previous:Item[]=[]
export default function PocketStockTicker({items:incoming,loading,onOpen}:{
  items:Item[];loading:boolean;onOpen:(asset:Asset)=>void
}){
  useEffect(()=>{if(incoming.length>=2)previous=incoming},[incoming])
  const fallback=incoming.length<2
  const items=fallback?previous.filter(item=>Date.now()-item.fetchedAt<300000):incoming
  const oldest=Math.min(...items.map(item=>item.fetchedAt))
  const delayed=fallback||Date.now()-oldest>=60000
  return <section aria-label="Trending stocks">
    <div className="flex min-h-11 flex-wrap items-center gap-x-2">
      <h2 className="text-base font-semibold">Trending stocks</h2>
      <span className="text-xs text-gray-500 dark:text-gray-400">24h</span>
      <a href="https://www.coingecko.com/en/api?utm_source=pocket&utm_medium=referral" target="_blank" rel="noopener noreferrer" className="ml-auto inline-flex min-h-11 items-center text-xs text-gray-500 dark:text-gray-400" aria-label="Volume data powered by CoinGecko">
        <span className="mr-1.5 text-[11px]">Volume by</span>
        <img alt="CoinGecko" src="/brand/CG-Lockup-2.svg" className="w-20 dark:hidden"/>
        <img alt="CoinGecko" src="/brand/CG-Lockup.svg" className="hidden w-20 dark:block"/>
      </a>
    </div>
    {items.length<2?(loading?<div role="status" aria-label="Loading trending stocks" className="flex h-12 items-center gap-4"><PocketSkeletonBar className="h-4 flex-1"/><PocketSkeletonBar className="h-4 flex-1"/></div>:<p role="status" className="flex h-12 items-center text-xs text-gray-500 dark:text-gray-400">Trending prices are temporarily unavailable.</p>):<div className="flex items-center">
      {delayed&&<span className="mr-2 shrink-0 text-xs text-gray-500 dark:text-gray-400">As of {new Date(oldest).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</span>}
      <div className="min-w-0 flex-1"><PocketQuoteTape items={items} onOpen={onOpen} icon={asset=><img draggable={false} src={asset.icon} alt="" className="h-6 w-6 rounded-full object-contain"/>}/></div>
    </div>}
  </section>
}
