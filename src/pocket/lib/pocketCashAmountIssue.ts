export function pocketCashAmountIssue(message:string,asset:string) {
 const minimum=message.match(/\b(?:enter at least|minimum (?:input )?amount(?: is|:)?)\s+(\d+(?:\.\d+)?)\s+([a-z][a-z0-9]*)\b/i)
 if(minimum&&minimum[2].toUpperCase()===asset.toUpperCase()&&Number(minimum[1])>0){
  return {label:'Amount too small',hint:'Enter at least '+minimum[1]+' '+asset+'.'}
 }
 if(/\bamount (?:is )?too small|amount is below the route minimum/i.test(message))return {label:'Amount too small',hint:''}
 if(/no route is available/i.test(message))return {label:'No route available',hint:'Choose another asset or network.'}
 if(/this amount is unavailable for this pair|no executable quote/i.test(message))return {label:'Amount unavailable',hint:''}
 return null
}
