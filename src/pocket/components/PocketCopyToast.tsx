import {createPortal} from 'react-dom'
import {Check} from './PocketIcons'

export default function PocketCopyToast({message}:{message:string}){
 return createPortal(<div role="status" aria-live="polite" className="pointer-events-none fixed left-1/2 top-[calc(var(--pocket-safe-top)+4.25rem)] z-[100] flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-gray-200 bg-white px-3.5 py-2 text-xs font-semibold text-gray-800 shadow-[0_12px_32px_rgba(15,23,42,0.16)] dark:border-[#262626] dark:bg-[#171717] dark:text-white"><Check className="h-3.5 w-3.5 text-blue-500" />{message}</div>,document.body)
}
