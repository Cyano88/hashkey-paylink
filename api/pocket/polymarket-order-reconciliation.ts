import type {Settlement} from './polymarket-settlement.js'
import type {orderEnvelope} from './polymarket-order-signature.js'

type Envelope=ReturnType<typeof orderEnvelope>
type Fill={id:string;shares:string;price:string;transaction:string}
export type Result={state:'checking'|'unfilled'|'failed'}|{state:'confirmed'|'partial';fills:Fill[];settlement?:Settlement}
const pending={state:'checking'} as const
function units(v:unknown){
 if(typeof v!=='string'||!/^\d{1,24}(\.\d{1,6})?$/.test(v))throw Error('Invalid trade amount')
 const [n,f='']=v.split('.')
 return BigInt(n+f.padEnd(6,'0'))
}
function same(v:unknown,expected:string){return typeof v==='string'&&v.toLowerCase()===expected.toLowerCase()}

// Reconcile only this FOK taker. Neither a POST acknowledgment nor a wallet delta is a fill.
export async function reconcileOrder(env:Envelope,order:any,page:(cursor:string)=>Promise<any>):Promise<Result>{
 const c=env.typed.message.contents,buy=c.side===0
 function matches(row:any){
  return same(row?.maker_address,c.maker)&&same(row.market,env.condition)&&row.asset_id===String(c.tokenId)&&row.side===(buy?'BUY':'SELL')
 }
 if(!matches(order)||!same(order.id,env.orderHash)||order.order_type!=='FOK')return pending
 const matched=units(order.size_matched)
 const status=String(order.status).replace(/^ORDER_STATUS_/,'')
 const cancelled=status==='CANCELED'||status==='CANCELLED'
 if(!matched)return cancelled?{state:'unfilled'}:pending
 if(status!=='MATCHED'&&!cancelled)return pending
 const ids=new Set<string>(),seen=new Set<string>(),fills:Fill[]=[]
 let cursor='MA==',total=0n,failed=0n,principal=0n
 for(let i=0;i<10;i++){
  if(seen.has(cursor))return pending
  seen.add(cursor)
  const batch=await page(cursor)
  if(!Array.isArray(batch?.data))return pending
  for(const t of batch.data){
   if(!same(t?.taker_order_id,env.orderHash))continue
   if(!matches(t)||t.trader_side!=='TAKER'||typeof t.id!=='string'||!t.id||ids.has(t.id))return pending
   ids.add(t.id)
   const shares=units(t.size),price=units(t.price)
   if(!shares||price<=0n||price>=1000000n||(buy?price>BigInt(env.limit):price<BigInt(env.limit)))return pending
   total+=shares
   principal+=price*shares
   const state=String(t.status).replace(/^TRADE_STATUS_/,'')
   if(state==='FAILED'){failed+=shares;continue}
   if(state!=='CONFIRMED'||typeof t.transaction_hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(t.transaction_hash)||/^0x0+$/i.test(t.transaction_hash))return pending
   fills.push({id:t.id,shares:String(shares),price:String(price),transaction:t.transaction_hash})
  }
  cursor=batch.next_cursor
  if(cursor==='LTE=')break
  if(typeof cursor!=='string'||!cursor||cursor.length>512)return pending
 }
 if(cursor!=='LTE='||total!==matched||(!buy&&total>c.makerAmount))return pending
 if(failed===total)return {state:'failed'}
 // Keep price * size in fixed point. This is not a fee-inclusive receipt.
 const budget=c.makerAmount*1000000n
 if(buy&&principal>budget)return pending
 const full=buy?total>=c.takerAmount&&budget-principal<BigInt(env.limit)*100n:total===c.makerAmount
 return {state:full&&!failed&&!cancelled?'confirmed':'partial',fills}
}
