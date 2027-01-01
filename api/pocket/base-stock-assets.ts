import tokens from '../../src/pocket/lib/pocketBaseStocks.json' with {type:'json'}
export const baseStocks:Record<string,{address:string;decimals:number}>=Object.fromEntries(
  tokens.map(t=>[t.symbol,{address:t.address,decimals:8}])
)

export function directStockReview(symbol:string,side:string,review:unknown){
  if(!Object.hasOwn(baseStocks,symbol)||!['buy','sell'].includes(side))return false
  const route=(review as {route?:string})?.route
  return route==='base-direct-'+side+'-v2'||(symbol==='NVDAc'&&route===(side==='buy'?'nvda-direct-buy-v1':'nvda-direct-v1'))
}
