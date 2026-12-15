import {formatUnits} from 'viem'

/** Truncate to token units; never round a percentage above the available balance. */
export function pocketBalanceUnits(value:string|number,decimals:number):bigint{
 const text=String(value),match=text.match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i)
 if(!match||!Number.isInteger(decimals)||decimals<0||decimals>36)return 0n
 const digits=match[1]+(match[2]||''),shift=decimals+Number(match[3]||0)-(match[2]?.length||0)
 if(Math.abs(shift)>100)return 0n
 return shift>=0?BigInt(digits)*10n**BigInt(shift):BigInt(digits)/10n**BigInt(-shift)
}
export function pocketPercentage(value:string|number,decimals:number,percent:number){
 return formatUnits(pocketBalanceUnits(value,decimals)*BigInt(percent)/100n,decimals)
}

/** Read-only quotes. Reserve additive input fees, then verify the final amount. */
export async function pocketMaximum<Q>(balance:string|number,decimals:number,quote:(amount:string)=>Promise<Q>,reserve:(quote:Q)=>bigint,canSpend:(quote:Q)=>boolean){
 const available=pocketBalanceUnits(balance,decimals)
 if(available<=0n)throw Error('Balance unavailable.')
 let candidate=available/2n||1n,upper=available,best=0n
 for(let pass=0;pass<6&&candidate>0n;pass++){
  let result:Q
  try{result=await quote(formatUnits(candidate,decimals))}
  catch(error){
   if(!/^Insufficient (?:ETH|SOL|POL|BNB|funds|balance)\b/i.test((error as Error).message))throw error
   upper=candidate-1n
   if(upper<=best)break
   candidate=best+(upper-best+1n)/2n
   continue
  }
  const held=reserve(result)
  if(held>=available)throw Error('Insufficient funds for the network fee.')
  const target=available-held
  if(canSpend(result)&&candidate<=target){
   best=candidate
   if(best===target||best===upper)break
  }else if(!canSpend(result)&&candidate<=target){
   throw Error('Balance unavailable. Refresh to continue.')
  }
  upper=upper<target?upper:target
  if(upper<=best)break
  candidate=upper
 }
 if(best>0n)return formatUnits(best,decimals)
 throw Error('A spendable amount could not be confirmed.')
}
