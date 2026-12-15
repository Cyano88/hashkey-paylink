/** Conservative display rounding only. Transaction amounts remain untouched. */
export function formatPocketQuoteAmount(value:string,direction:'down'|'up'='down',significantDigits=6){
 if(!/^\d+(?:\.\d+)?$/.test(value))return '\u2014'
 const [whole,fraction='']=value.split('.'),digits=(whole+fraction).replace(/^0+/,'')||'0'
 const remove=Math.max(0,digits.length-significantDigits),factor=10n**BigInt(remove),units=BigInt(digits)
 const rounded=(units/factor+(direction==='up'&&units%factor?1n:0n))*factor
 const raw=rounded.toString().padStart(fraction.length+1,'0'),cut=raw.length-fraction.length
 return fraction.length?(raw.slice(0,cut)+'.'+raw.slice(cut)).replace(/\.?0+$/,''):raw
}
