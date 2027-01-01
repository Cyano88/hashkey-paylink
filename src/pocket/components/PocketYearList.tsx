import {yearContract} from '../lib/yearContract'
import PocketPredictionAssetIcon from './PocketPredictionAssetIcon'
import {ChevronDown,ChevronRight} from './PocketIcons'
import {outcomeCents,type MarketCard} from './PocketMarketCards'

export function yearCloseDate(seconds:number){
 return new Date(seconds*1000).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZoneName:'short'})
}
export default function PocketYearList({cards,term,stale,expanded,onExpand,onOpen}:{
 cards:MarketCard[];term:string;stale:boolean;expanded:string;onExpand:(code:string)=>void;onOpen:(card:MarketCard)=>void
}){
 const query=term.replaceAll(',','')
 const groups=['BTC','SPX','NDX'].map(asset=>{
   const rows=cards.flatMap(card=>{
     const c=yearContract(card.ticker)
     if(!c||c.asset!==asset||![c.name,c.asset,c.label,c.question,asset==='SPX'?'sp500 spx s&p':''].join(' ').toLowerCase().replaceAll(',','').includes(query))return []
     return [{card,c}]
   })
   return {asset,rows}
 }).filter(g=>g.rows.length)
 if(!groups.length)return <p role="status" className="text-sm text-gray-500">{term?'No long-term markets match your search.':'No long-term markets are open.'}</p>
 return <>
  <p className="text-xs text-gray-600 dark:text-gray-400">Trading closes {yearCloseDate(groups[0].rows[0].card.closesAt)}</p>
  {groups.map(({asset,rows})=>{
    const open=expanded===asset||(!expanded&&groups.length===1)
    return <section key={asset} className="rounded-2xl border border-gray-200 bg-gray-50 px-4 dark:border-[#222] dark:bg-[#141416]">
      <button type="button" aria-expanded={open} className="flex min-h-[76px] w-full items-center gap-3 text-left" onClick={()=>onExpand(open?'-':asset)}>
       <PocketPredictionAssetIcon asset={asset} size={36}/>
       <span className="flex-1"><span className="block font-semibold">{rows[0].c.name}</span><span className="text-xs text-gray-500 dark:text-gray-400">{asset==='BTC'?'2026 highs and lows':'2026 closing level'} &middot; {rows.length} {rows.length===1?'market':'markets'}</span></span>
       <ChevronDown className={'h-4 w-4 '+(open?'rotate-180':'')}/>
      </button>
      {open&&<div className="border-t border-gray-200 dark:border-neutral-800">
       <div className="flex items-center gap-2 pt-3 text-xs font-medium text-gray-500 dark:text-gray-400"><span className="flex-1">{asset==='BTC'?'Price reached':'Closing level'}</span><span className="w-12 text-right">Yes</span><span className="w-12 text-right">No</span><span className="w-3"/></div>
       {rows.map(({card,c})=>{
        const yes=stale?'':outcomeCents(card.yesAsk),no=stale?'':outcomeCents(card.noAsk)
        return <button type="button" key={card.ticker} aria-label={c.question+' Yes '+(yes||'unavailable')+', No '+(no||'unavailable')} className="flex min-h-14 w-full items-center gap-2 border-b border-gray-200 py-2 text-sm tabular-nums last:border-0 dark:border-neutral-800" onClick={()=>{if(card.closesAt*1000>Date.now())onOpen(card)}}>
          <span className="min-w-0 flex-1 text-left font-medium">{card.ticker.startsWith('WXSPXPOS')?'Above 2025 close':c.title.replace('Bitcoin above','Above').replace(' in 2026','')}</span>
          <span className={'w-12 text-right font-semibold '+(yes?'text-emerald-700 dark:text-emerald-300':'text-gray-500')}>{yes||'\u2014'}</span>
          <span className={'w-12 text-right font-semibold '+(no?'text-rose-700 dark:text-rose-300':'text-gray-500')}>{no||'\u2014'}</span>
          <ChevronRight className="h-3 w-3 text-gray-500"/>
        </button>
       })}
       <p className="py-3 text-xs text-gray-500 dark:text-gray-400">{stale?'Refreshing offers':'\u2014 means no offer is available.'}</p>
      </div>}
    </section>
  })}
 </>
}