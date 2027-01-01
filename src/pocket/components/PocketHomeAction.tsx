import type { ReactNode } from 'react'
import {Lock} from './PocketIcons'
export default function PocketHomeAction({label,icon,onClick,busy=false,locked=false}:{label:string;icon:ReactNode;onClick:()=>void;busy?:boolean;locked?:boolean}) {
  return <button type="button" aria-busy={busy} aria-disabled={locked||undefined} aria-label={locked?`${label}, locked during web preview`:label} disabled={busy||locked} onClick={onClick} className={'group flex min-h-20 flex-col items-center justify-center gap-2 py-1 text-sm font-medium '+(locked?'cursor-not-allowed text-gray-400 dark:text-gray-600':'text-gray-700 dark:text-gray-200')}>
    <span className={'relative flex h-14 w-14 items-center justify-center rounded-2xl border bg-white shadow-sm transition-colors dark:bg-[#121212] dark:shadow-none '+(locked?'border-gray-100 opacity-50 dark:border-[#262626]':'border-gray-100 group-active:bg-gray-100 dark:border-[#262626] dark:group-active:bg-[#202020]')}>{icon}{locked&&<Lock className="absolute -right-1 -top-1 h-4 w-4 rounded-full bg-white p-0.5 text-gray-500 dark:bg-[#121212] dark:text-gray-400"/>}</span>
    <span>{label}</span>
  </button>
}
