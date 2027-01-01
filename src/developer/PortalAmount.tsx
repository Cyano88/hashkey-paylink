import {AssetMark,networkNames} from './AssetMark'

const symbols:Record<string,string>={USD:'$',NGN:'\u20a6',KES:'KSh',UGX:'USh',TZS:'TSh',GBP:'\u00a3',EUR:'\u20ac'}

// Keep amounts as decimal strings. Rounding through Number can hide small balances.
export function portalNumber(raw:string){
 const match=/^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/.exec(raw)
 if(!match)return raw
 const integer=match[2].replaceAll(',','').replace(/\B(?=(\d{3})+(?!\d))/g,',')
 const fraction=(match[3]||'').replace(/0+$/,'').padEnd(2,'0')
 return match[1]+integer+'.'+fraction
}
export function PortalAmount({amount,currency,network}:{network?:string;amount:string|number;currency?:string}){
 const code=(currency||'').trim().toUpperCase()
 const value=portalNumber(String(amount))
 const symbol=Object.hasOwn(symbols,code)?symbols[code]:undefined
 const token=code==='USDC'||code==='USDT'
 const sign=/^[+-]/.test(value)?value[0]:''
 const text=symbol?sign+symbol+(symbol.length>1?'\u202f':'')+value.slice(sign.length):value
 const chain=network?.trim().toLowerCase()
 const tokenIcon=<AssetMark name={code} fallback={<span className="portal-amount-code">{code}</span>} label={code}/>
 const ticker=<span className="portal-amount-code">{code}</span>
 return <span className="portal-amount" data-asset={code} title={code}>
  {token?chain&&Object.hasOwn(networkNames,chain)?<span className="portal-token-network">
   {tokenIcon}<AssetMark chain name={chain} label={networkNames[chain]}/>
  </span>:tokenIcon:!symbol&&code?ticker:null}
  <span className="portal-amount-value">{text}</span>
 </span>
}
