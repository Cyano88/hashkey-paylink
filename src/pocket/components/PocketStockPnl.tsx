import PocketAmountShimmer from './PocketAmountShimmer'
import {stockChangeTone,stockChangeAmount,stockChangePercent} from '../lib/pocketStockChange'
export default function PocketStockPnl({value,compact=false,loading=false}:{loading?:boolean;compact?:boolean;value:{usd:number;percent:number;partial?:boolean}|null}){
 if(!value||!Number.isFinite(value.usd)||!Number.isFinite(value.percent))return loading?<span className={'block '+(compact?'mt-1 text-right':'mb-2 text-center')}><PocketAmountShimmer label="Loading investment performance"/></span>:null
 return <span aria-label="Investment performance" className={'block text-xs font-medium tabular-nums '+(compact?'mt-1 text-right ':'mb-2 text-center ')+stockChangeTone(value.usd)}>{stockChangeAmount(value.usd)} ({stockChangePercent(value.percent)})</span>
}
