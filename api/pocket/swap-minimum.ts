/** Compare exact input units before fees. USDC defines the one-unit floor. */
export function assertSwapMinimum(units:bigint,decimals:number,symbol:string,usdPrice?:number|string,purpose?:'cash'){
 const price=symbol==='USDC'?'1':String(usdPrice??'')
 const parts=/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(price)
 if(!parts||!Number.isFinite(Number(price))||Number(price)<=0||Math.abs(Number(parts[3]||0))>100)
  throw Object.assign(Error('Could not verify the swap value. Try again.'),{status:503})
 const fraction=parts[2]||'',scale=decimals+fraction.length-Number(parts[3]||0)
 const value=units*BigInt(parts[1]+fraction)
 if(value*10n**BigInt(Math.max(-scale,0))<10n**BigInt(Math.max(scale,0)))
  throw Object.assign(Error(purpose==='cash'?'Minimum top-up is $1.00.':'Minimum swap is $1.00.'),{status:422,code:'swap_below_minimum'})
}
