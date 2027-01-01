export const longTermMarketsEnabled = false

// Explicit 2026 contracts. A series alone is never an order identifier.
type Contract={asset:'BTC'|'NDX'|'SPX';name:string;label:string;question:string;title:string;group:string;range?:string}
export function yearContract(ticker=''):Contract|undefined{
  if(typeof ticker!=='string')return
  const price=(n:number)=>n.toLocaleString('en-US',{maximumFractionDigits:2})
  if(ticker==='WXSPXPOS-26YE-YES')return {asset:'SPX',name:'S&P 500',group:'S&P 500',label:'S&P 500 higher in 2026',title:'S&P 500 closes 2026 higher than 2025',question:'Will the S&P 500 close 2026 above its 2025 close?'}
  const btc=/^WXBTCYR-26(?:HIGH-A(100|110|120)K|LOW-B(45|50|55)K|200K-YES)$/.exec(ticker)
  if(btc){
    const direction=btc[2]?'below':'above'
    const target='$'+price(btc[1]?Number(btc[1])*1000-.01:btc[2]?Number(btc[2])*1000:200000)
    const range=direction+' '+target
    return {asset:'BTC',name:'Bitcoin',group:'Bitcoin',range,title:btc[1]||btc[2]?range[0].toUpperCase()+range.slice(1):'Bitcoin above $200,000 in 2026',label:'BTC '+range+' in 2026',question:'Will Bitcoin trade '+range+' at any point in 2026?'}
  }
  const index=/^WX(SPX|NDX)-26YE-((?:LT|GT)?[1-9][0-9]{3,4})$/.exec(ticker)
  if(!index)return
  const sp=index[1]==='SPX',asset=sp?'SPX':'NDX',name=sp?'S&P 500':'Nasdaq 100'
  const min=sp?4000:19000,max=sp?9000:33000,step=sp?200:500
  const key=index[2],lo=Number(key)
  let title:string,range:string
  if(key==='LT'+min||key==='GT'+max){
    title=key.startsWith('LT')?'Below '+price(min):'Above '+price(max)
    range=title.toLowerCase()
  }else{
    if(!Number.isInteger(lo)||lo<min||lo>=max||(lo-min)%step!==0)return
    const hi=lo+step===max?max:lo+step-.01
    title=price(lo)+' to '+price(hi)
    range='between '+price(lo)+' and '+price(hi)
  }
  return {asset,name,range,title,group:name,label:asset+' 2026 '+title,question:'Will the '+name+' close '+range+' at year-end 2026?'}
}
export const yearSeries=(s:string)=>/^WX(?:BTCYR|NDX|SPX|SPXPOS)$/.test(s)
