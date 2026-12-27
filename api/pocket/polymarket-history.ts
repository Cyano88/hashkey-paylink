import type {Address} from 'viem'
export async function recentMarketActivity(wallet:Address,read=fetch){
 const url=new URL('https://data-api.polymarket.com/v2/activity')
 url.searchParams.set('user',wallet)
 url.searchParams.set('limit','100')
 const response=await read(url,{signal:AbortSignal.timeout(6500),redirect:'error',cache:'no-store'})
 if(!response.ok)throw Error('Activity unavailable')
 const body=await response.json()
 if(!Array.isArray(body?.data))throw Error('Invalid market history')
 return body.data.flatMap((row:any,index:number)=>{
  if(row?.proxy_wallet?.toLowerCase()!==wallet.toLowerCase())throw Error('Incorrect market wallet')
  if(row.type!=='TRADE'&&row.type!=='REDEEM')return []
  const kind=row.type==='REDEEM'?'redeem':row.side==='BUY'?'buy':row.side==='SELL'?'sell':null
  if(!kind||!Number.isSafeInteger(row.timestamp)||row.timestamp<=0||
     typeof row.title!=='string'||!row.title.trim()||typeof row.outcome!=='string'||
     !/^0x[0-9a-f]{64}$/i.test(row.transaction_hash)||!Number.isFinite(row.usdc_size)||row.usdc_size<0||
     !Number.isFinite(row.size)||row.size<0)throw Error('Unexpected activity')
  return [{id:row.transaction_hash+':'+index,at:row.timestamp*1000,kind,title:row.title,
    outcome:row.outcome,shares:row.size,usd:row.usdc_size,hash:row.transaction_hash}]
 })
}
