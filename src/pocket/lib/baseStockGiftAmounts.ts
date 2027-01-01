// Raw token units. BaseStockGifts.feeFor rounds down once, before addition.
const denominator=200n
const maxUint=(1n<<256n)-1n
function valid(value:bigint){
 if(typeof value!=='bigint'||value<0n||value>maxUint)throw RangeError('Invalid stock quantity')
}
export function baseStockGiftAmounts(units:bigint){
 valid(units)
 const fee=units/denominator
 const total=units+fee
 valid(total)
 return {units,fee,total}
}
export function maxBaseStockGift(balance:bigint){
 valid(balance)
 // Largest u for which u + floor(u / 200) <= balance.
 return ((balance+1n)*denominator-1n)/(denominator+1n)
}
