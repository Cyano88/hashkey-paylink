export default function PocketPredictionAssetIcon({asset,size=36,className=''}:{asset:string;size?:number;className?:string}){
  const code=/^(?:WX)?(BTC|ANT|NVDA|ZEC|ETH|SOL|XRP|HYPE)/i.exec(asset)?.[1]?.toUpperCase()||asset.toUpperCase()
  const outer=className+' shrink-0'
  if(code==='SPX'||code==='NDX')return <span aria-hidden="true" className={outer+' inline-grid place-items-center rounded-full font-bold text-white '+(code==='SPX'?'bg-red-700':'bg-cyan-700')} style={{width:size,height:size,fontSize:size*.32}}>{code}</span>
  if(code==='BTC')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}>
    <circle cx="20" cy="20" r="20" fill="#F7931A"/>
    <path d="M23.9 18.1c1.7-.8 2.5-2.1 2.2-3.8-.4-2.3-2.5-3.2-5.5-3.5l.7-3h-1.8l-.7 2.9c-.5 0-1 0-1.5.1l.7-3h-1.8l-.7 3.1-3.6.9.5 1.8s1.3-.4 1.3-.4c.8-.2 1.2.2 1.4.7l-1.8 7.8c-.1.3-.4.7-.9.6l-1.3-.3-.9 2.1 3.5.9-.7 3h1.8l.7-2.9c.5.1 1 .2 1.5.2l-.7 2.9h1.8l.7-3.1c3.9.2 6.4-.9 6.9-3.8.4-2.3-.9-3.5-3-4.2zm-5.6-4.9c1.2.1 3.6.3 3.2 2.2-.4 1.7-2.7 1.4-3.8 1.2zm-1.4 9.8.8-3.5c1.4.3 4.4.4 4 2.5-.4 1.9-3.4 1.4-4.8 1z" fill="#fff"/>
  </svg>
  if(code==='ETH')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}><circle cx="20" cy="20" r="20" fill="#627EEA"/><path fill="#fff" d="M20 6.5 10.5 20 20 25.6 29.5 20 20 6.5Zm0 29 9.5-13.1L20 28 10.5 22.4 20 35.5Z"/><path fill="#C1CCF7" d="M20 6.5v19.1l9.5-5.6L20 6.5Zm0 21.5v7.5l9.5-13.1L20 28Z"/></svg>
  if(code==='SOL'||code==='NVDA'||code==='ZEC'){
    const src=code==='SOL'?'/brand/solana-logo.jpeg':code==='NVDA'?new URL('../assets/world-nvda.png',import.meta.url).href:new URL('../assets/world-zec.png',import.meta.url).href
    return <img src={src} alt="" width={size} height={size} aria-hidden="true" className={outer+' rounded-full object-contain'}/>
  }
  if(code==='ANT')return <img src={new URL('../assets/world-ant.png',import.meta.url).href} alt="" width={size} height={size} aria-hidden="true" className={outer+' rounded-full object-cover'}/>
  if(code==='HYPE')return <img src={new URL('../assets/hyperliquid-token.png',import.meta.url).href} alt='' width={size} height={size} aria-hidden='true' className={outer+' rounded-full object-cover'}/>
  if(code==='USDC')return <svg width={size} height={size} viewBox='0 0 40 40' aria-hidden='true' className={outer}><circle cx='20' cy='20' r='20' fill='#2775CA'/><text x='20' y='27' textAnchor='middle' fill='#fff' fontSize='22' fontWeight='600' fontFamily='Arial,sans-serif'>$</text></svg>
  if(code==='XRP')return <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" className={outer}><circle cx="20" cy="20" r="20" fill="#23292F"/><path d="M12.1 10.5c1.1 0 2.1.4 2.9 1.2l5 5 5-5a4.1 4.1 0 0 1 5.8 0l-7.9 7.9a4.1 4.1 0 0 1-5.8 0l-7.9-7.9a4.1 4.1 0 0 1 2.9-1.2Zm15.8 19c-1.1 0-2.1-.4-2.9-1.2l-5-5-5 5a4.1 4.1 0 0 1-5.8 0l7.9-7.9a4.1 4.1 0 0 1 5.8 0l7.9 7.9a4.1 4.1 0 0 1-2.9 1.2Z" fill="#fff"/></svg>
  return null
}
