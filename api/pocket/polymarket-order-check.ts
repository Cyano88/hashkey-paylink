import {getAddress,type Address} from 'viem'
import {resolveOutcome} from './polymarket-board.js'
export type CheckOrder={ticker:string;outcome:'Up'|'Down';side:'BUY'|'SELL';shares?:string;spend?:string}
const scale=1000000n
export function validCheck(v:unknown):v is CheckOrder{
 const o=v as CheckOrder
 return !!o&&Object.keys(o).length===4&&typeof o.ticker==='string'&&/^PM(BTC|ETH|SOL|XRP|HYPE|ZEC)(5|15|60)M-[1-9]\d{9}$/.test(o.ticker)&&
   ['Up','Down'].includes(o.outcome)&&['BUY','SELL'].includes(o.side)&&(o.side==='BUY'&&typeof o.spend==='string'&&/^[1-9]\d{0,16}$/.test(o.spend)&&BigInt(o.spend)>=scale&&BigInt(o.spend)%10000n===0n||typeof o.shares==='string'&&/^[1-9]\d{0,16}$/.test(o.shares)&&BigInt(o.shares)%10000n===0n)
}
function check(x:unknown):asserts x{if(!x)throw Error('Recheck market')}
function decimal(v:unknown){
 check(typeof v==='string'&&/^\d{1,20}(\.\d{1,6})?$/.test(v))
 const [n,f='']=v.split('.')
 return BigInt(n)*scale+BigInt(f.padEnd(6,'0'))
}
export async function reservations(wallet:Address,asset:string,side:CheckOrder['side'],read:(cursor:string)=>Promise<any>){
 let cursor='MA==',sum=0n
 const pages=new Set<string>(),ids=new Set<string>()
 for(let i=0;i<10;i++){
  check(!pages.has(cursor));pages.add(cursor)
  const page=await read(cursor)
  check(Array.isArray(page?.data))
  for(const o of page.data){
   check(typeof o?.id==='string'&&o.id&&!ids.has(o.id)&&getAddress(o.maker_address)===getAddress(wallet)&&['BUY','SELL'].includes(o.side))
   ids.add(o.id)
   if(side!==o.side)continue
   check(typeof o.asset_id==='string'&&/^\d{1,78}$/.test(o.asset_id))
   if(side==='SELL'&&asset!==o.asset_id)continue
   check(o.status==='LIVE'&&['GTC','GTD'].includes(o.order_type))
   const size=decimal(o.original_size),left=size-decimal(o.size_matched)
   check(size>0n&&left>=0n)
   if(side==='SELL')sum+=left
   else{
    const p=decimal(o.price)
    check(p>0n&&p<scale)
    sum+=(left*p+scale-1n)/scale
   }
  }
  if(page.next_cursor==='LTE=')return sum
  check(typeof page.next_cursor==='string'&&page.next_cursor.length&&page.next_cursor.length<4097)
  cursor=page.next_cursor
 }
 throw Error('Open orders incomplete')
}

// Amount-entry ceiling only. A fresh depth check is still mandatory before review and signing.
export function affordableUnits(balance:bigint,reserved:bigint,side:CheckOrder['side'],rate:bigint){
 check(balance>=0n&&reserved>=0n&&rate>=0n&&rate<scale)
 const free=balance>reserved?balance-reserved:0n
 const principal=side==='BUY'?free*scale/(scale+rate):free
 return principal/10000n*10000n
}
export async function capacityMarket(input:CheckOrder,read:typeof fetch,signal:AbortSignal,resolve=resolveOutcome){
 const {asset,condition,closesAt}=await resolve(input.ticker,input.outcome)
 const r=await read('https://clob.polymarket.com/clob-markets/'+condition,{signal,redirect:'error',cache:'no-store'})
 check(r.ok)
 const m=await r.json()
 check(m?.v==='v2'&&m.c===condition&&m.ao===true&&m.t?.some((t:any)=>t.t===asset&&t.o===input.outcome))
 check(m.fd?.e===1&&m.fd.to===true&&typeof m.fd.r==='number'&&m.fd.r>=0&&m.fd.r<1)
 return {asset,condition,closesAt,rate:String(decimal(String(m.fd.r))),side:input.side}
}

// Read-only depth check for a share-sized, all-or-nothing request. No signature or submission.
export async function checkDepth(input:CheckOrder,read=fetch,resolve=resolveOutcome,clock=Date.now){
 check(validCheck(input))
 const {asset,other,condition,minimum,closesAt}=await resolve(input.ticker,input.outcome)
 const signal=AbortSignal.timeout(4500)
 async function get(path:string){
  const r=await read('https://clob.polymarket.com/'+path,{signal,redirect:'error',cache:'no-store'})
  check(r.ok);return r.json()
 }
 const [m,b]=await Promise.all([get('clob-markets/'+condition),get('book?token_id='+asset)])
 check(m?.v==='v2'&&m.c===condition&&m.ao===true&&Array.isArray(m.t)&&m.t.length===2&&
  m.t.some((t:any)=>t.t===asset&&t.o===input.outcome)&&m.t.some((t:any)=>t.t===other&&t.o===(input.outcome==='Up'?'Down':'Up')))
 check(b?.version==='v2'&&b.market===condition&&b.asset_id===asset&&b.neg_risk===false&&m.mos===minimum&&Number(b.min_order_size)===minimum&&
  [0.1,0.01,0.005,0.0025,0.001,0.0001].includes(m.mts)&&[0.1,0.01,0.005,0.0025,0.001,0.0001].includes(Number(b.tick_size)))
 const at=Number(b.timestamp),now=clock()
 check(Number.isSafeInteger(at)&&at<=now+1000&&now<closesAt*1000)
 if(now-at>5000)throw Error('Price expired')
 // The live book can lag a tick change. Only accept a price valid under both schedules.
 const bookStep=decimal(String(b.tick_size)),metaStep=decimal(String(m.mts))
 const shares=BigInt(input.shares??'0')
 const minimumUnits=decimal(String(minimum))
 // V2 immediate taker orders can execute below the advertised book size.
 // Keep that size for legacy share-buy previews. validCheck requires at least
 // one dollar for spend buys and whole hundredths of a share for sells.
 check(minimumUnits>0n&&(input.side==='SELL'||input.spend!==undefined||shares>=minimumUnits))
 function levels(rows:unknown,asc:boolean){
  check(Array.isArray(rows))
  const seen=new Set<bigint>()
  return rows.map(r=>{
   const price=decimal(r.price),size=decimal(r.size)
   check(price>0n&&price<scale&&price%bookStep===0n&&size>0n&&!seen.has(price))
   seen.add(price)
   return {price,size}
  }).sort((a,b)=>Number(a.price-b.price)*(asc?1:-1))
 }
 const asks=levels(b.asks,true),bids=levels(b.bids,false)
 check(!asks.length||!bids.length||asks[0].price>bids[0].price)
 const buy=input.side==='BUY'
 let remaining=shares,limit=0n,gross=0n,fees=0n
 check(m.fd?.e===1&&m.fd.to===true&&typeof m.fd.r==='number'&&m.fd.r>=0&&m.fd.r<1)
 const rate=decimal(String(m.fd.r))
 if(input.spend!==undefined){
  const spend=BigInt(input.spend)
  let left=spend*scale,expected=0n
  for(const {price,size} of asks){
   const cost=price*size<left?price*size:left
   left-=cost;limit=price
   expected+=cost/price
   fees+=cost*rate*(scale-price)
   if(!left)break
  }
  if(left)throw Error('Insufficient order book depth')
  check(limit%metaStep===0n)
  const precision=(step:bigint)=>step===100000n?1000n:step===10000n?100n:step===5000n||step===1000n?10n:1n
  const increment=precision(metaStep)>precision(bookStep)?precision(metaStep):precision(bookStep)
  const floorShares=spend*scale/limit/increment*increment
  check(floorShares>=scale&&spend*scale<floorShares*(limit+100n))
  const fee=(fees+scale**3n-1n)/scale**3n
  // Upper bound in pUSD even if the matching price improves. No builder fee.
  const reserve=(spend*rate+scale-1n)/scale
  return {asset,condition,closesAt,rate:String(rate),bookStep:String(bookStep),metaStep:String(metaStep),side:input.side,shares:String(floorShares),limit:String(limit),
   minimumUnits:String(floorShares<minimumUnits?scale:minimumUnits),makerAmount:input.spend,takerAmount:String(floorShares),expectedShares:String(expected),
   estimatedFee:String(fee),estimatedValue:String(spend+fee),required:String(spend+reserve),
   expires:Math.min(at+5000,closesAt*1000)}
 }
 for(const {price,size} of buy?asks:bids){
  const fill=size<remaining?size:remaining
  remaining-=fill;limit=price
  gross+=fill*price
  fees+=fill*rate*price*(scale-price)
  if(!remaining)break
 }
 if(!buy&&!bids.length)throw Error('SELL_NO_BIDS')
 if(remaining)throw Error('Insufficient order book depth')
 check(limit%metaStep===0n)
 const fee=(fees+scale**3n-1n)/scale**3n
 const value=buy?(gross+scale-1n)/scale:gross/scale
 const worst=shares*limit/scale
 check((!buy||gross>=scale*scale)&&value>fee)
 return {asset,condition,closesAt,rate:String(rate),bookStep:String(bookStep),metaStep:String(metaStep),side:input.side,shares:String(shares),...(!buy&&{makerAmount:String(shares),takerAmount:String(worst)}),limit:String(limit),estimatedFee:String(fee),
  estimatedValue:String(buy?value+fee:value-fee),required:String(buy?worst+(shares*rate*limit*(scale-limit)+scale**3n-1n)/scale**3n:shares),
  expires:Math.min(at+5000,closesAt*1000)}
}
