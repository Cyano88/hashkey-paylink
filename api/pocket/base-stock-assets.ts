import tokens from '../../src/pocket/lib/pocketBaseStocks.json' with {type:'json'}
export const baseStocks:Record<string,{address:string;decimals:number}>=Object.fromEntries(
  tokens.map(t=>[t.symbol,{address:t.address,decimals:8}])
)
