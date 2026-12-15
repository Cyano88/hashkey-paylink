export function PocketWorldMark({size=16,className=''}:{size?:number;className?:string}){
  return <img src="/brand/worldxyz-globe.png" alt="" aria-hidden="true" width={size} height={size} className={'shrink-0 rounded-full object-cover '+className}/>
}

export default function PocketPoweredByWorld({compact=false}:{compact?:boolean}){
  return <div className={'flex items-center justify-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 '+(compact?'py-1':'py-4')} aria-label="Powered by World">
    <span>Powered by</span>
    <span className="inline-flex items-center gap-1 font-semibold tracking-tight text-gray-800 dark:text-gray-100">
      <img src="/brand/worldxyz-globe.png" alt="" width="16" height="16" className="h-4 w-4 shrink-0 rounded-full object-cover" />
      <span>world</span>
    </span>
  </div>
}
