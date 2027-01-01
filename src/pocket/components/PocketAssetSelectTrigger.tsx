import {forwardRef,type ReactNode} from 'react'
import {ChevronDown} from './PocketIcons'
import {cn} from '../../lib/utils'

/** The existing Bridge asset selector, shared by every swap token picker. */
const PocketAssetSelectTrigger=forwardRef<HTMLButtonElement,{label:string;open:boolean;disabled?:boolean;onClick():void;icon?:ReactNode;children:ReactNode;className?:string}>(function PocketAssetSelectTrigger(p,ref){
 return <button ref={ref} type="button" aria-label={p.label} aria-haspopup="dialog" aria-expanded={p.open} disabled={p.disabled} onClick={p.onClick} className={cn('flex min-h-11 w-full items-center gap-3 rounded-2xl bg-gray-100 px-4 text-sm font-semibold text-gray-950 disabled:opacity-50 dark:bg-[#171717] dark:text-white',p.className)}>{p.icon}<span className="min-w-0 flex-1 truncate text-left">{p.children}</span><ChevronDown className="h-4 w-4 shrink-0 text-gray-500"/></button>
})
export default PocketAssetSelectTrigger
