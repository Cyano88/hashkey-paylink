import {PocketSkeletonBar} from './PocketContentSkeletons'

function MarketCardSkeleton(){
  return <div aria-hidden="true" className="rounded-2xl border border-gray-200 bg-gradient-to-br from-white via-gray-50 to-emerald-50/40 p-4 shadow-sm dark:border-neutral-800 dark:from-[#141616] dark:via-[#171717] dark:to-[#121b17] dark:shadow-none">
    <div className="flex items-center gap-3"><span className="h-9 w-9 shrink-0 rounded-full bg-gray-200/80 pocket-shimmer dark:bg-white/[0.08]"/><PocketSkeletonBar className="h-4 w-36"/><span className="ml-auto h-4 w-4 rounded-full bg-gray-200/80 pocket-shimmer dark:bg-white/[0.08]"/></div>
    <PocketSkeletonBar className="mb-3 mt-3 h-3 w-40"/>
    <div className="space-y-1"><div className="flex min-h-9 items-center justify-between"><PocketSkeletonBar className="h-3 w-8"/><PocketSkeletonBar className="h-6 w-12 rounded-full"/></div><div className="flex min-h-9 items-center justify-between"><PocketSkeletonBar className="h-3 w-10"/><PocketSkeletonBar className="h-6 w-12 rounded-full"/></div></div>
  </div>
}

export function PocketPredictionMarketsSkeleton(){
  return <section role="status" aria-label="Loading prediction markets" aria-busy="true" className="space-y-3">
    <div aria-hidden="true" className="flex gap-2 overflow-hidden"><PocketSkeletonBar className="h-11 w-16 shrink-0 rounded-full"/><PocketSkeletonBar className="h-11 w-20 shrink-0 rounded-full"/><PocketSkeletonBar className="h-11 w-20 shrink-0 rounded-full"/></div>
    {[0,1,2].map(item=><MarketCardSkeleton key={item}/>) }
  </section>
}

export function PocketPredictionDetailSkeleton({message,onRefresh}:{message?:string;onRefresh?:()=>void}={}){
  return <section role="status" aria-label="Loading market details" aria-busy="true" className="flex min-h-[570px] flex-1 flex-col gap-5">
    <span className="sr-only">Loading market details</span>
    {message?<div role="status" className="flex min-h-[52px] items-center justify-between gap-3 text-sm"><span className="text-gray-600 dark:text-gray-400">{message}</span>{onRefresh&&<button type="button" className="min-h-11 shrink-0 px-2 font-semibold" onClick={onRefresh}>Refresh</button>}</div>:<div aria-hidden="true" className="flex h-[52px] items-center justify-between gap-3"><span className="flex items-center gap-2"><span className="h-10 w-10 rounded-full bg-gray-200/80 pocket-shimmer dark:bg-white/[0.08]"/><PocketSkeletonBar className="h-5 w-40"/></span><span className="space-y-1 text-right"><PocketSkeletonBar className="h-3 w-10"/><PocketSkeletonBar className="h-6 w-14"/></span></div>}
    <div aria-hidden="true" className="rounded-3xl border border-gray-200 bg-gradient-to-br from-white via-emerald-50/30 to-rose-50/30 p-4 shadow-sm dark:border-neutral-800 dark:from-[#101415] dark:via-[#101a17] dark:to-[#1b1216] dark:shadow-none">
      <div className="grid grid-cols-2 gap-3"><div className="rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><PocketSkeletonBar className="h-3 w-20"/><PocketSkeletonBar className="mt-2 h-5 w-28"/></div><div className="rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><PocketSkeletonBar className="h-3 w-20"/><PocketSkeletonBar className="mt-2 h-5 w-28"/></div></div>
      <div className="mt-4 flex h-36 items-end gap-2 overflow-hidden rounded-2xl bg-gray-50/70 px-4 pb-5 pt-4 dark:bg-white/[0.025]">{[30,44,35,58,48,65,54,77,62,83,70].map((height,index)=><span key={index} className="pocket-shimmer w-full rounded-t-full bg-emerald-300/60 dark:bg-emerald-700/40" style={{height:height+'%'}}/>)}</div>
      <div className="mt-3 flex justify-between"><PocketSkeletonBar className="h-3 w-12"/><PocketSkeletonBar className="h-3 w-12"/><PocketSkeletonBar className="h-3 w-12"/></div>
      <div className="mt-3 flex justify-between"><PocketSkeletonBar className="h-3 w-24"/><PocketSkeletonBar className="h-3 w-28"/></div>
    </div>
    <PocketSkeletonBar className="h-12 w-full rounded-2xl"/>
    <div aria-hidden="true" className="mt-auto grid grid-cols-2 gap-3"><PocketSkeletonBar className="h-14 rounded-2xl"/><PocketSkeletonBar className="h-14 rounded-2xl"/></div>
  </section>
}

export function PocketPredictionListSkeleton({label='Loading predictions'}:{label?:string}){
  return <div role="status" aria-label={label} aria-busy="true" className="divide-y divide-gray-100 dark:divide-neutral-800">
    {[0,1,2].map(item=><div key={item} aria-hidden="true" className="flex min-h-[76px] items-center gap-3 py-3"><span className="h-9 w-9 shrink-0 rounded-full bg-gray-200/80 pocket-shimmer dark:bg-white/[0.08]"/><span className="min-w-0 flex-1 space-y-2"><PocketSkeletonBar className="h-3 w-36 max-w-full"/><PocketSkeletonBar className="h-3 w-24 max-w-full"/></span><span className="space-y-2 text-right"><PocketSkeletonBar className="ml-auto h-3 w-16"/><PocketSkeletonBar className="ml-auto h-3 w-12"/></span></div>)}
  </div>
}
