import { xLayerHoldingAssets, type StockBalanceSnapshot } from './pocketXStocksWallet'
const prefix = 'pocket:xstocks:display:v1:'
// Display only. Never hydrate the executable balance cache from device storage.
export function readStockDisplayCache(owner: string): StockBalanceSnapshot | undefined {
 if (!owner) return
 try {
  const s=JSON.parse(localStorage.getItem(prefix+encodeURIComponent(owner)) || 'null')
  if (!s || s.complete !== true || !Array.isArray(s.holdings) || s.holdings.length > xLayerHoldingAssets.length || !Number.isSafeInteger(s.observedAt) || s.observedAt <= 0 || s.observedAt > Date.now()+5000 || !(s.source==='okx'?s.blockHash===null&&s.blockNumber===null:(s.source===undefined||s.source==='rpc')&&/^0x[0-9a-f]{64}$/i.test(s.blockHash))) return
  const integer=(v:unknown)=>{if(typeof v!=='string'||!/^\d{1,78}$/.test(v))throw Error('Invalid cached balance');return BigInt(v)}
  const seen=new Set<string>()
  return {...s,earn:s.earn?{usdc:integer(s.earn.usdc),usdt:integer(s.earn.usdt)}:undefined,cash:s.cash==null?null:integer(s.cash),usdt:s.usdt==null?null:integer(s.usdt),gas:integer(s.gas),blockNumber:s.source==='okx'?null:integer(s.blockNumber),holdings:s.holdings.map((h:any)=>{
   const asset=xLayerHoldingAssets.find(a=>a.address.toLowerCase()===h.asset?.address?.toLowerCase())
   if(!asset||seen.has(asset.address)||!Number.isInteger(h.decimals)||h.decimals<0||h.decimals>36||(asset?.symbol==='USDe'&&h.decimals!==18)||(asset?.symbol==='USDG'&&h.decimals!==6))throw Error('Invalid cached holding')
   seen.add(asset.address);return {asset,units:integer(h.units),decimals:h.decimals}
  })}
 } catch {return}
}
export function saveStockDisplayCache(owner:string,snapshot:StockBalanceSnapshot) {
 try {localStorage.setItem(prefix+encodeURIComponent(owner),JSON.stringify(snapshot,(_k,v)=>typeof v==='bigint'?v.toString():v))}catch {/* In-memory display remains available. */}
}
