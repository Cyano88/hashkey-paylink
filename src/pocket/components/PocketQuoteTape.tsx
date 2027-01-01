import {useEffect,useRef,useState} from 'react'
import {stockChangePercent,stockChangeTone} from '../lib/pocketStockChange'
import './PocketStockTicker.css'

import type {ReactNode} from 'react'

export default function PocketQuoteTape<T extends {name:string;symbol:string}>({items,icon,onOpen}:{
  items:{asset:T;price:string;change:number}[];icon:(asset:T)=>ReactNode;onOpen:(asset:T)=>void
}){
  const pressedAt=useRef(0)
  const [holding,setHolding]=useState(false)
  const viewport=useRef<HTMLDivElement>(null)
  const group=useRef<HTMLDivElement>(null)
  const [overflow,setOverflow]=useState(false)
  const ready=items.length>=2
  useEffect(()=>{
    if(!ready||!viewport.current||!group.current)return
    const view=viewport.current,strip=group.current
    const measure=()=>setOverflow(strip.offsetWidth>view.clientWidth)
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(view);observer.observe(strip)
    return ()=>observer.disconnect()
  },[ready])
  if(!ready)return null
  const lane=(copy:boolean)=><div ref={copy?undefined:group} className="flex shrink-0" aria-hidden={copy||undefined}>
    {items.map(({asset,price,change})=><button type="button" key={asset.symbol} tabIndex={copy?-1:0}
      aria-label={asset.name+', '+price+', '+stockChangePercent(change)+' in 24 hours'}
      className="inline-flex h-12 shrink-0 items-center gap-2 whitespace-nowrap text-sm font-semibold tabular-nums"
      onClick={e=>{if(e.detail===0||performance.now()-pressedAt.current<450)onOpen(asset)}}>
      {icon(asset)}
      {asset.symbol}
      <span className="font-medium">{price}</span>
      <span className={stockChangeTone(change)}>{stockChangePercent(change)}</span>
      <span className="mx-3 h-4 w-px bg-gray-200 dark:bg-white/15"/>
    </button>)}
  </div>
  return <div ref={viewport} className="pocket-stock-tape" onPointerDown={()=>{pressedAt.current=performance.now();setHolding(true)}}
      onPointerUp={()=>setHolding(false)} onPointerCancel={()=>setHolding(false)} onPointerLeave={()=>setHolding(false)}>
      <div className="flex w-max" style={{animation:overflow?'pocket-tape '+items.length*7+'s linear infinite':'none',animationPlayState:holding?'paused':'running'}}>
        {lane(false)}{overflow&&lane(true)}
      </div>
    </div>
}
