type Fill={withdraw:boolean;gross:string;fee:string;share_units:string|null}
const positive=(value:unknown):value is string=>typeof value==='string'&&/^[1-9]\d{0,77}$/.test(value)

// Lifetime vault performance. The separate transfer into the user's Base wallet
// is outside this position. Never use an estimated Gateway fee as a settled cost.
export function performance(fills:Fill[],shares:bigint,current:bigint){
 const unknown={deposited:null,earnings:null}
 let deposited=0n,returned=0n,owned=0n
 for(const fill of fills){
  if(!positive(fill.share_units)||!positive(fill.gross)||(!positive(fill.fee)&&(fill.withdraw||fill.fee!=='0')))return unknown
  const amount=BigInt(fill.gross),fee=BigInt(fill.fee),change=BigInt(fill.share_units)
  if(amount<=fee)return unknown
  if(fill.withdraw){
   owned-=change
   returned+=amount-fee
  }else{
   owned+=change
   deposited+=amount
  }
  if(owned<0n)return unknown
 }
 if(owned!==shares||current<0n||(!shares&&current!==0n))return unknown
 return {deposited:String(deposited),earnings:String(current+returned-deposited)}
}
