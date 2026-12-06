import type {PocketDisplayCurrency} from './pocketDisplayCurrency'

type DisplayRate={currency:string;rate:number;expiresAt:number;stale?:boolean}

/** Formats USD-valued prediction figures in Pocket's selected display currency. */
export function pocketPredictionMoney(amount:number,currency:PocketDisplayCurrency,quote?:DisplayRate|null,now=Date.now()):string|null{
  if(!Number.isFinite(amount)||amount<0)return null
  if(currency==='USDC')return new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2}).format(amount)
  if(amount===0)return new Intl.NumberFormat(currency==='UGX'?'en-UG':'en-NG',{style:'currency',currency,minimumFractionDigits:0,maximumFractionDigits:0,currencyDisplay:'narrowSymbol'}).format(0)
  if(!quote||quote.currency!==currency||quote.stale||quote.expiresAt<=now||!Number.isFinite(quote.rate)||quote.rate<=0)return null
  const value=amount*quote.rate
  if(!Number.isFinite(value))return null
  const locale=currency==='UGX'?'en-UG':'en-NG'
  return '≈ '+new Intl.NumberFormat(locale,{style:'currency',currency,minimumFractionDigits:0,maximumFractionDigits:0,currencyDisplay:'narrowSymbol'}).format(value)
}
