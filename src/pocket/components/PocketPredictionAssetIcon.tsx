export default function PocketPredictionAssetIcon({asset,size=36}:{asset:string;size?:number}){
  if(asset!=='BTC')return null
  return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className="shrink-0">
    <circle cx="20" cy="20" r="20" fill="#F7931A"/>
    <path d="M23.9 18.1c1.7-.8 2.5-2.1 2.2-3.8-.4-2.3-2.5-3.2-5.5-3.5l.7-3h-1.8l-.7 2.9c-.5 0-1 0-1.5.1l.7-3h-1.8l-.7 3.1-3.6.9.5 1.8s1.3-.4 1.3-.4c.8-.2 1.2.2 1.4.7l-1.8 7.8c-.1.3-.4.7-.9.6l-1.3-.3-.9 2.1 3.5.9-.7 3h1.8l.7-2.9c.5.1 1 .2 1.5.2l-.7 2.9h1.8l.7-3.1c3.9.2 6.4-.9 6.9-3.8.4-2.3-.9-3.5-3-4.2zm-5.6-4.9c1.2.1 3.6.3 3.2 2.2-.4 1.7-2.7 1.4-3.8 1.2zm-1.4 9.8.8-3.5c1.4.3 4.4.4 4 2.5-.4 1.9-3.4 1.4-4.8 1z" fill="#fff"/>
  </svg>
}
