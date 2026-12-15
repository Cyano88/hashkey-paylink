import {formatPocketAssetAmount} from '../lib/pocketAmountDisplay'
import PocketAmountShimmer from './PocketAmountShimmer'
import {useContext} from 'react'
import {CashDisplayContext,recentSelectorValue,usePocketSelectorValuation} from './PocketSelectorValuation'
import {formatPocketDollarAmount} from '../lib/pocketMoney'
export type PocketSelectorHolding={network?:string;asset:string;quantity:number|string|null;stale?:boolean;loading?:boolean;unavailable?:boolean;valueUsd?:number|null;showAsset?:boolean}
/** Display-only holdings supplied by the parent: opening a sheet never fetches. */
export default function PocketSelectorBalance({network='',asset,quantity,loading,unavailable,valueUsd,showAsset=true,pickerLabel}:PocketSelectorHolding & {pickerLabel?:string}){
 const valuation=usePocketSelectorValuation()
 const status=useContext(CashDisplayContext)
 const saved=pickerLabel&&quantity==null?status?.(network,asset):undefined
 if(saved){quantity=saved.quantity;valueUsd=saved.valueUsd}
 const known=quantity!=null&&String(quantity).trim()!==''&&Number.isFinite(Number(quantity))&&Number(quantity)>=0
 const direct=valuation?.(network,asset,quantity,valueUsd)
 const recent=pickerLabel&&known&&!direct&&valueUsd==null?recentSelectorValue(network,asset,Number(quantity)):undefined
 const usd=pickerLabel&&known&&Number(quantity)===0?0:valueUsd??recent
 const dollar=usd!=null&&Number.isFinite(usd)&&usd>=0?(usd>0&&usd<0.01?'<$0.01':'$'+formatPocketDollarAmount(usd)):undefined
 const equivalent=direct??(recent!=null?valuation?.(network,asset,quantity,recent):undefined)??(pickerLabel||!valuation?dollar:undefined)
 const isLoading=loading??(quantity==null&&!unavailable),amount=quantity==null?null:Number(quantity)
 const belowCent=amount!=null&&amount>0&&Boolean(equivalent&&/\$0\.00\b/.test(equivalent))
 const quantityLabel=amount==null?null:formatPocketAssetAmount(String(quantity),asset)
 const equivalentLabel=belowCent?equivalent?.replace(/\$0\.00\b/,'<$0.01'):equivalent
 if(pickerLabel){
   const displayQuantity=!known?null:amount===0?'0.00':formatPocketAssetAmount(String(quantity),asset)
   const showPrice=known&&equivalentLabel?.replace(/^\u2248\s*/, '')
   const waiting=known?loading:isLoading
   return <>
     <span className="flex min-w-0 flex-1 flex-col items-start">
       <span>{pickerLabel}</span>
       <span className="min-h-4 text-xs font-normal tabular-nums text-gray-500 dark:text-gray-400">
         {displayQuantity}
       </span>
     </span>
     <span className="shrink-0 text-right font-medium tabular-nums">{showPrice?showPrice:waiting?<PocketAmountShimmer className="w-16" label={'Updating '+asset+(known?' value':' balance')}/>:<span className="text-xs font-normal text-gray-500 dark:text-gray-400">{known?'Price unavailable':'Balance unavailable'}</span>}</span>
   </>
 }
 return <span className="shrink-0 text-xs tabular-nums"><span className={'ml-auto flex w-fit max-w-full flex-col '+(showAsset?'items-center':'items-end text-right')}><span className="block">{quantity==null?isLoading?<PocketAmountShimmer label={'Updating '+asset+' balance'}/>:'Balance unavailable':quantityLabel+(showAsset?' '+asset:'')}</span>{equivalentLabel&&<span className="mt-1 block text-xs font-normal text-gray-500 dark:text-gray-400">{equivalentLabel}</span>}</span></span>
}
