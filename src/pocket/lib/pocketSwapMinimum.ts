export const SWAP_MINIMUM_MESSAGE='Minimum swap is $1.00.'
export function belowSwapMinimum(symbol:string,amount:string,price?:number){
 if(!/^\d+(?:\.\d+)?$/.test(amount)||!/[1-9]/.test(amount))return false
 if(symbol==='USDC')return BigInt(amount.split('.')[0])===0n
 return price!=null&&Number.isFinite(price)&&price>0&&Number(amount)*price<1
}
