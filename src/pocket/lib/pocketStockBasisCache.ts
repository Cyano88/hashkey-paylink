import type {StockBasis} from './pocketStockPnl'
const key='pocket:stock-basis-display:v1'
const cache=new Map<string,{at:number;basis:StockBasis}>()
const decimal=(v:unknown)=>typeof v==='string'&&/^(0|[1-9]\d*)(\.\d{1,36})?$/.test(v)
function valid(b:StockBasis){return !!b&&typeof b.wallet==='string'&&!!b.positions&&typeof b.positions==='object'&&Object.values(b.positions).every(p=>!!p&&decimal(p.quantity)&&(p.costUsd===null||decimal(p.costUsd))&&(p.knownQuantity===undefined||decimal(p.knownQuantity))&&(p.knownCostUsd===undefined||decimal(p.knownCostUsd)))}
try{const rows=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(rows))for(const [scope,item] of rows.slice(-4))if(typeof scope==='string'&&valid(item?.basis)&&scope.endsWith(':'+item.basis.wallet.toLowerCase())&&Number.isFinite(item.at)&&item.at<=Date.now()&&Date.now()-item.at<86400000)cache.set(scope,item)}catch{/* Invalid saved evidence is ignored. */}
export const cachedStockBasis=(scope:string)=>cache.get(scope)?.basis||null
export function saveStockBasis(scope:string,basis:StockBasis|null){
 if(basis&&!valid(basis))throw Error('Invalid stock basis')
 cache.delete(scope);if(basis)cache.set(scope,{at:Date.now(),basis});if(cache.size>4)cache.delete(cache.keys().next().value!)
 try{localStorage.setItem(key,JSON.stringify([...cache]))}catch{/* Memory still supports route transitions. */}
}
