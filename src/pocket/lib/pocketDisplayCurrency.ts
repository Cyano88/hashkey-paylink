export type PocketDisplayCurrency = 'USDC' | 'NGN' | 'UGX'
export const normalizePocketDisplayCurrency = (value: unknown): PocketDisplayCurrency => value === 'NGN' || value === 'UGX' ? value : 'USDC'
const listeners = new Set<() => void>()
export function readPocketDisplayCurrency(email: string): PocketDisplayCurrency {
  try { return normalizePocketDisplayCurrency(localStorage.getItem('pocket.stablecoins.currencyPreference:' + email.trim().toLowerCase()) ?? localStorage.getItem('pocket.xstocks.displayCurrency:' + email.trim().toLowerCase()) ?? localStorage.getItem('pocket.stablecoins.currency:' + email.trim().toLowerCase())) } catch { return 'USDC' }
}
// Explicit device preferences take priority over cached server profile defaults.
export function savePocketDisplayCurrency(email: string, value: PocketDisplayCurrency) {
  localStorage.setItem('pocket.stablecoins.currencyPreference:' + email.trim().toLowerCase(), value)
  listeners.forEach(listener => listener())
}
export function legacyPocketCurrency(email:string):PocketDisplayCurrency|null {
  const owner=email.trim().toLowerCase()
  const value=localStorage.getItem('pocket.stablecoins.currencyPreference:'+owner)??localStorage.getItem('pocket.xstocks.displayCurrency:'+owner)
  return value==='USDC'||value==='NGN'||value==='UGX'?value:null
}
export function clearLegacyPocketCurrency(email:string){
  const owner=email.trim().toLowerCase()
  localStorage.removeItem('pocket.stablecoins.currencyPreference:'+owner)
  localStorage.removeItem('pocket.xstocks.displayCurrency:'+owner)
}
export async function persistPocketCurrency(email:string,value:PocketDisplayCurrency,save:(value:PocketDisplayCurrency)=>Promise<{displayCurrency:PocketDisplayCurrency}|null>){
 const profile=await save(value)
 if(!profile||profile.displayCurrency!==value)return false
 clearLegacyPocketCurrency(email)
 publishPocketDisplayCurrency(email,value)
 return true
}
export function publishPocketDisplayCurrency(email: string, value: unknown) {
  try { localStorage.setItem('pocket.stablecoins.currency:' + email.trim().toLowerCase(), normalizePocketDisplayCurrency(value)) } catch {}
  listeners.forEach(listener => listener())
}
export function subscribePocketDisplayCurrency(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function formatPocketFiatAmount(value: number, currency: 'USD' | 'NGN' | 'UGX' | 'KES' | 'EUR' | 'GBP') {
  if (!Number.isFinite(value)) return '\u2014'
  const whole = currency === 'NGN' || currency === 'UGX' || currency === 'KES'
  const locale = currency === 'NGN' ? 'en-NG' : currency === 'UGX' ? 'en-UG' : currency === 'KES' ? 'en-KE' : currency === 'EUR' ? 'en-IE' : currency === 'GBP' ? 'en-GB' : 'en-US'
  return new Intl.NumberFormat(locale, {style:'currency', currency, currencyDisplay:'narrowSymbol', minimumFractionDigits:whole?0:2, maximumFractionDigits:whole?0:2}).format(value)
}
export function pocketCurrencySymbol(currency: 'USD' | 'NGN' | 'UGX' | 'KES' | 'EUR' | 'GBP') {
  const locale = currency === 'NGN' ? 'en-NG' : currency === 'UGX' ? 'en-UG' : currency === 'KES' ? 'en-KE' : currency === 'EUR' ? 'en-IE' : currency === 'GBP' ? 'en-GB' : 'en-US'
  return new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay:'narrowSymbol'}).formatToParts(0).find(part=>part.type==='currency')?.value || currency
}
export function localCurrencyAmount(value: number, currency: 'NGN' | 'UGX' | 'KES') {
  return formatPocketFiatAmount(value, currency)
}
