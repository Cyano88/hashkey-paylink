export default function PocketPredictionAssetIcon({asset,size=36,className=''}:{asset:string;size?:number;className?:string}){
  const code=/^(?:WX)?(BTC|ETH|SOL|XRP|HYPE)/i.exec(asset)?.[1]?.toUpperCase()||asset.toUpperCase()
  const outer=className+' shrink-0'
  if(code==='BTC')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}>
    <circle cx="20" cy="20" r="20" fill="#F7931A"/>
    <path d="M23.9 18.1c1.7-.8 2.5-2.1 2.2-3.8-.4-2.3-2.5-3.2-5.5-3.5l.7-3h-1.8l-.7 2.9c-.5 0-1 0-1.5.1l.7-3h-1.8l-.7 3.1-3.6.9.5 1.8s1.3-.4 1.3-.4c.8-.2 1.2.2 1.4.7l-1.8 7.8c-.1.3-.4.7-.9.6l-1.3-.3-.9 2.1 3.5.9-.7 3h1.8l.7-2.9c.5.1 1 .2 1.5.2l-.7 2.9h1.8l.7-3.1c3.9.2 6.4-.9 6.9-3.8.4-2.3-.9-3.5-3-4.2zm-5.6-4.9c1.2.1 3.6.3 3.2 2.2-.4 1.7-2.7 1.4-3.8 1.2zm-1.4 9.8.8-3.5c1.4.3 4.4.4 4 2.5-.4 1.9-3.4 1.4-4.8 1z" fill="#fff"/>
  </svg>
  if(code==='ETH')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}><circle cx="20" cy="20" r="20" fill="#627EEA"/><path fill="#fff" d="M20 6.5 10.5 20 20 25.6 29.5 20 20 6.5Zm0 29 9.5-13.1L20 28 10.5 22.4 20 35.5Z"/><path fill="#C1CCF7" d="M20 6.5v19.1l9.5-5.6L20 6.5Zm0 21.5v7.5l9.5-13.1L20 28Z"/></svg>
  if(code==='SOL')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}><circle cx="20" cy="20" r="20" fill="#141414"/><path d="M10 12h20l-3.1 3.1H6.9L10 12Zm0 7.4h20l-3.1 3.1H6.9l3.1-3.1Zm0 7.5h20l-3.1 3.1H6.9l3.1-3.1Z" fill="#14F195"/><path d="m26.9 12 3.1 3.1H10L6.9 12h20Zm0 7.4 3.1 3.1H10l-3.1-3.1h20Zm0 7.5 3.1 3.1H10l-3.1-3.1h20Z" fill="#9945FF" opacity=".75"/></svg>
  if(code==='XRP'||code==='HYPE')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}><circle cx="20" cy="20" r="20" fill={code==='XRP'?'#23292F':'#2D2D35'}/>{code==='XRP'?<path d="M12.1 10.5c1.1 0 2.1.4 2.9 1.2l5 5 5-5a4.1 4.1 0 0 1 5.8 0l-7.9 7.9a4.1 4.1 0 0 1-5.8 0l-7.9-7.9a4.1 4.1 0 0 1 2.9-1.2Zm15.8 19c-1.1 0-2.1-.4-2.9-1.2l-5-5-5 5a4.1 4.1 0 0 1-5.8 0l7.9-7.9a4.1 4.1 0 0 1 5.8 0l7.9 7.9a4.1 4.1 0 0 1-2.9 1.2Z" fill="#fff"/>:<text x="20" y="28" textAnchor="middle" fill="#fff" fontSize="23" fontWeight="700" fontFamily="Arial,sans-serif">H</text>}</svg>
  return null
}
