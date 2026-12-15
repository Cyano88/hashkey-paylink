import {pickerAssetVisible} from '../lib/pocketPickerVisibility'
import {createContext,useContext,useState,type ReactNode} from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import PocketNetworkMark from './PocketNetworkMark'
import PocketAssetSelectTrigger from './PocketAssetSelectTrigger'
import PocketSelectorBalance from './PocketSelectorBalance'
import type {PocketSelectOption} from './PocketSelect'

export const SwapHoldingContext=createContext<((network:string,asset:string)=>PocketSelectOption['holding'])|null>(null)
const chainOrder=['arc','base','xlayer','bsc','solana','polygon','ethereum','arbitrum','celo']
const tokenOrder=['USDC','USDT','USDG','USDE','EURC','CNGN']
const rank=(order:string[],value:string)=>{const i=order.indexOf(value);return i<0?order.length:i}

export type SwapSide='from'|'to'
type Choice={symbol:string;network:string;label:string;holding?:PocketSelectOption['holding'];disabled?:boolean}
type LegacyAssetChoice={symbol:string;network:string;select():void}
export const LegacyAssetContext=createContext<LegacyAssetChoice|null>(null)
export const SwapEntryContext=createContext(false)
export const SwapSideContext=createContext<SwapSide|null>(null)
export const SwapPickerContext=createContext<{
 sourceOnly?:boolean
 observe?(side:SwapSide,symbol:string):void
 symbol(side:SwapSide):string
 network(side:SwapSide):string
 choices(side:SwapSide):Choice[]
 change(side:SwapSide,network:string,symbol:string):void
}|null>(null)

export default function PocketSwapPicker(p:{side:SwapSide;network:string;value:string;options:PocketSelectOption[];choices:Choice[];icon(symbol:string):ReactNode;disabled:boolean;select(network:string,symbol:string):void}){
 const [open,setOpen]=useState(false)
 const getHolding=useContext(SwapHoldingContext)
 const pair=useContext(SwapPickerContext)
 const title=pair?.sourceOnly?'Add cash from':p.side==='from'?'Convert from':'Convert to'
 const opposite=p.side==='to'?'from':'to'
 const sameAsset=(c:Choice)=>!!pair&&c.network===pair.network(opposite)&&c.symbol===pair.symbol(opposite)
 const reason='Already selected in '+(opposite==='from'?'From':'To')
 const alternate=useContext(LegacyAssetContext)
 const extra=p.side==='from'&&alternate&&alternate.symbol!==p.value?alternate:null
 const active=p.options.map(o=>({symbol:o.value,label:o.label,network:p.network,disabled:o.disabled,holding:o.holding}))
 const choices:Choice[]=[...active,...(extra?[{symbol:extra.symbol,network:extra.network,label:extra.symbol}]:[]),...p.choices.filter(c=>c.network!==p.network)]
 const labels:Record<string,string>={bsc:'BNB Chain',xlayer:'X Layer'}
 const label=(network:string)=>labels[network]??network[0].toUpperCase()+network.slice(1)
 function mark(symbol:string,network?:string,listRow=false){return <span className={listRow?'relative inline-flex shrink-0 [&>:first-child]:h-9 [&>:first-child]:w-9 [&>span:first-child]:text-base':'relative inline-flex shrink-0'}>{p.icon(symbol)}{network&&<span className="absolute -bottom-1 -right-1 rounded-full bg-white text-[11px] ring-1 ring-white dark:bg-gray-950 dark:ring-gray-950"><PocketNetworkMark network={network} inline/></span>}</span>}
 function close(){setOpen(false)}
 function choose(c:Choice){if(c.disabled||sameAsset(c))return;close();if(extra&&c.network===extra.network&&c.symbol===extra.symbol)extra.select();else p.select(c.network,c.symbol)}
 const rows=choices.filter(c=>pickerAssetVisible(c.symbol,c.network)).map(choice=>{
   const shared=getHolding?.(choice.network,choice.symbol)
   const holding=shared?.quantity!=null||!choice.holding||choice.holding.quantity==null&&shared?.unavailable?shared:choice.holding
   return {...choice,holding}
 })
 const list=rows.sort((a,b)=>
   Number(Number(b.holding?.quantity)>0)-Number(Number(a.holding?.quantity)>0)||
   (b.holding?.valueUsd??0)-(a.holding?.valueUsd??0)||
   Number(tokenOrder.includes(b.symbol.toUpperCase()))-Number(tokenOrder.includes(a.symbol.toUpperCase()))||
   rank(chainOrder,a.network)-rank(chainOrder,b.network)||
   rank(tokenOrder,a.symbol.toUpperCase())-rank(tokenOrder,b.symbol.toUpperCase()))
 return <><PocketAssetSelectTrigger label={title+' '+p.value+' on '+label(p.network)} open={open} disabled={p.disabled} onClick={()=>setOpen(true)} icon={mark(p.value,p.network)}>{p.value}</PocketAssetSelectTrigger>
 {open&&<PocketBottomSheet swipeToClose showCloseButton={false} maxHeight="90dvh" title={title} onClose={close}>
 <button type="button" className="sr-only focus:not-sr-only" onClick={close}>Close asset selector</button>
 <h2 className="mb-3 shrink-0 text-center text-sm font-semibold">{title}</h2>
 <div data-sheet-scroll data-swap-asset-list className="min-h-0 overflow-y-auto overscroll-contain">
 {list.map(c=>{
   const matches=sameAsset(c)
   return <button key={c.network+':'+c.symbol} type="button" aria-label={c.symbol+' on '+label(c.network)+(matches?', '+reason:'')} disabled={c.disabled||matches} className="flex min-h-14 w-full items-center gap-3 text-left text-sm font-semibold disabled:opacity-40" onClick={()=>choose(c)}>
     {mark(c.symbol,c.network,true)}
     {c.holding?<PocketSelectorBalance {...c.holding} pickerLabel={c.symbol}/>:<span className="flex-1">{c.symbol}</span>}
   </button>
 })}

 </div>
 </PocketBottomSheet>}</>
}
