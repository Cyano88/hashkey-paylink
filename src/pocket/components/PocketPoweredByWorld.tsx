import worldXyzGlobe from '../assets/worldxyz-globe.png'

export function PocketWorldMark({size=18,className=''}:{size?:number;className?:string}){
  return <img src={worldXyzGlobe} width={size} height={size} alt="" aria-hidden="true" className={'shrink-0 object-contain '+className}/>
}

export default function PocketPoweredByWorld({compact=false}:{compact?:boolean}){
  return <div className={'flex items-center justify-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 '+(compact?'py-1':'py-4')} aria-label="Powered by World">
    <span>Powered by</span>
    <span className="inline-flex items-center gap-1 font-semibold tracking-tight text-gray-800 dark:text-gray-100">
      <PocketWorldMark />
      <span>world</span>
    </span>
  </div>
}
