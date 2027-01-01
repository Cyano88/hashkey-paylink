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

export function predictionEquivalent(usd:number,currency:PocketDisplayCurrency,fx?:DisplayRate|null,now=Date.now()){
  if(!Number.isFinite(usd)||usd<0)return null
  if(currency!=='USDC'&&(!fx||fx.currency!==currency||fx.stale||!Number.isFinite(fx.expiresAt)||fx.expiresAt<=now||!Number.isFinite(fx.rate)||fx.rate<=0))return null
  const value=usd*(currency==='USDC'?1:fx!.rate)
  if(!Number.isFinite(value))return null
  const digits=currency==='UGX'?0:2
  const unit=currency==='USDC'?'$':currency==='NGN'?'₦':'USh '
  const minimum=digits?0.01:1
  if(value>0&&value<minimum)return '< '+unit+minimum
  return '≈ '+unit+value.toLocaleString('en-US',{minimumFractionDigits:digits,maximumFractionDigits:digits})
}

export function signedPredictionPnl(n:number,currency:PocketDisplayCurrency,quote?:DisplayRate|null){
  if(!Number.isFinite(n))return 'Checking P&L'
  const value=Math.abs(n)
  const formatted=predictionEquivalent(value,currency,quote)
  if(value>0&&value<0.01&&(currency==='USDC'||!formatted)){
    return (n>0?'+':'−')+value.toLocaleString('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:6})
  }
  const display=formatted??predictionEquivalent(value,'USDC')
  return (n>0?'+':n<0?'−':'')+(display||'').replace(/^≈ /,'')
}
