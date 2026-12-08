import {type ReactNode} from 'react'
import PocketAmountShimmer from './PocketAmountShimmer'

/** Unknown is never zero. Balance reads retry quietly in the background. */
export default function PocketBalanceRefresh({lastKnown}:{failed?:boolean;loading?:boolean;lastKnown?:ReactNode}){
 if(lastKnown!==undefined&&lastKnown!==null)return <span>{lastKnown}</span>
 return <PocketAmountShimmer label="Updating balance"/>
}
