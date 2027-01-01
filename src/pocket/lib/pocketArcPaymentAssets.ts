// Canonical Arc payment assets. Additions require verified contracts and swap routes.
export const ARC_PAYMENT_ASSETS = [
  { address: '0x3600000000000000000000000000000000000000', symbol: 'USDC', decimals: 6 },
  { address: '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1', symbol: 'EURC', decimals: 6 },
] as const

export function isArcPaymentAddress(address: string): boolean {
  return ARC_PAYMENT_ASSETS.some(asset => asset.address.toLowerCase() === address.toLowerCase())
}

export function curatedArcPaymentTokens<T extends { address: string; symbol: string; decimals: number }>(tokens: T[]): T[] {
  return ARC_PAYMENT_ASSETS.flatMap(asset => {
    const token = tokens.find(item => item.address.toLowerCase() === asset.address.toLowerCase()
      && item.symbol === asset.symbol && item.decimals === asset.decimals)
    return token ? [token] : []
  })
}

/** Display valuation only; token quantities remain exact for transaction construction. */
export function arcPaymentValueUsd(token: {symbol:string;balance:string|null;balanceStatus:string;priceUSD?:number}):number|null {
  if(token.balanceStatus!=='ok'||token.balance===null||token.balance.trim()==='')return null
  const amount=Number(token.balance)
  if(!Number.isFinite(amount)||amount<0)return null
  if(amount===0)return 0
  const price=token.symbol==='USDC'?1:token.priceUSD
  if(typeof price!=='number'||!Number.isFinite(price)||price<=0)return null
  const value=amount*price
  return Number.isFinite(value)?value:null
}
export function arcPaymentTotalUsd(tokens: Array<{address:string;symbol:string;decimals:number;balance:string|null;balanceStatus:string;priceUSD?:number}>):number|null {
  const assets=curatedArcPaymentTokens(tokens)
  if(assets.length!==ARC_PAYMENT_ASSETS.length)return null
  const values=assets.map(arcPaymentValueUsd)
  if(values.some(value=>value===null))return null
  const total=values.reduce<number>((sum,value)=>sum+value!,0)
  return Number.isFinite(total)?total:null
}
