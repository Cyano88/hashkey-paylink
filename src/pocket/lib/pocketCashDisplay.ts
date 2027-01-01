import {formatPocketFiatAmount,type PocketDisplayCurrency} from './pocketDisplayCurrency'

/** Display only. Never use this estimate to construct a debit or payout. */
export function pocketCashDisplay(amount:number|null,currency:PocketDisplayCurrency,quote?:{currency:string;asset?:string;rate:number;expiresAt:number;stale?:boolean}|null,now=Date.now()):string|null {
 if(amount===null||!Number.isFinite(amount)||amount<0)return null
 if(currency==='USDC')return formatPocketFiatAmount(amount,'USD')
 if(amount===0)return formatPocketFiatAmount(0,currency)
 if(!quote||quote.currency!==currency||(quote.asset&&quote.asset!=='USDC')||quote.stale||quote.expiresAt<=now||!Number.isFinite(quote.rate)||quote.rate<=0)return null
 const local=amount*quote.rate
 return Number.isFinite(local)?'≈ '+formatPocketFiatAmount(local,currency):null
}
