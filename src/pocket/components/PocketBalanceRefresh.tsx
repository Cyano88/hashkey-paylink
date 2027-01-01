import {type ReactNode} from 'react'
import PocketAmountShimmer from './PocketAmountShimmer'

/** Unknown is never zero. Balance reads retry quietly in the background. */
export default function PocketBalanceRefresh({failed=false,loading=false,lastKnown,onRefresh}:{failed?:boolean;loading?:boolean;lastKnown?:ReactNode;onRefresh?:()=>void}){
 if(lastKnown!==undefined&&lastKnown!==null)return <span>{lastKnown}</span>
 if(failed&&!loading)return <span role="status" className="inline-flex items-center gap-2 text-sm font-medium text-white/75 dark:text-gray-500"><span>Balance unavailable</span>{onRefresh&&<button type="button" onClick={onRefresh} className="underline underline-offset-2">Try again</button>}</span>
 return <PocketAmountShimmer label="Updating balance"/>
}
