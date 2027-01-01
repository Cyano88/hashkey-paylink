// Selection only. Keep existing balances, pending work and receipts readable.
const stockOnlySymbols = new Set(['USDG','USDE'])
export function pickerAssetVisible(symbol:string,network?:string){
 const chain=network?.replace(/[ -]/g,'').toLowerCase()
 if(chain && chain!=='xlayer' && chain!=='196')return true
 return !stockOnlySymbols.has(symbol.trim().toUpperCase())
}
