import {createHash} from 'node:crypto'
import type {PoolClient} from 'pg'
import type {PocketActivityRow} from '../../src/pocket/lib/pocketSchemas.js'
import type {Result} from './polymarket-order-reconciliation.js'
import type {CheckOrder} from './polymarket-order-check.js'
import type {orderEnvelope} from './polymarket-order-signature.js'

export type MarketTrade={id:string;wallet:string;kind:'buy'|'sell';at:number;outcome:string;title:string;condition:string;asset:string;
 shares:string;gross:string;fee?:string;net?:string;partial:boolean;hashes:string[];legs:{hash:string;shares:string}[]}
const decimal=(n:bigint,scale:number)=>{
 const s=String(n).padStart(scale+1,'0')
 return s.slice(0,-scale)+('.'+s.slice(-scale)).replace(/0+$/,'').replace(/\.$/,'')
}
export const tradeKey=(owner:string)=>'pocket:pm-trades:v1:'+createHash('sha256').update(owner).digest('hex')

// Only verified confirmed legs enter Activity. Quantity * price is gross, never net or an estimated fee.
export function tradeReceipt(input:CheckOrder,env:ReturnType<typeof orderEnvelope>,result:Result):MarketTrade|undefined{
 if(!('fills' in result)||!result.fills.length)return
 const c=env.typed.message.contents
 const legs=new Map<string,bigint>()
 let size=0n
 for(const f of result.fills){
  const hash=f.transaction.toLowerCase()
  const quantity=BigInt(f.shares)
  legs.set(hash,(legs.get(hash)??0n)+quantity)
  size+=quantity
 }
 const settled=result.settlement
 if(!settled)return
 const title=input.ticker.split('-')[0].slice(2).replace(/(\d+)M$/,' $1 min')
 return {id:'polymarket:order:'+env.orderHash.toLowerCase(),wallet:c.maker,at:Number(c.timestamp),
  kind:input.side==='BUY'?'buy':'sell',outcome:input.outcome,title,asset:String(c.tokenId),condition:env.condition,
  partial:result.state==='partial',shares:decimal(size,6),gross:decimal(BigInt(settled.grossUnits),6),net:decimal(BigInt(settled.netUnits),6),fee:decimal(BigInt(settled.feeUnits),6),hashes:[...legs.keys()],
  legs:Array.from(legs,([hash,n])=>({hash,shares:decimal(n,6)}))}
}

// Caller holds the order lock. Serialize per-owner receipts inside the same PostgreSQL transaction.
export async function saveTrade(client:PoolClient,owner:string,trade:MarketTrade){
 const key=tradeKey(owner)
 await client.query("insert into render_durable_kv(store_key,value,updated_at) values ($1,'[]'::jsonb,now()) on conflict (store_key) do nothing",[key])
 const prior:MarketTrade[]=(await client.query('select value from render_durable_kv where store_key=$1 for update',[key])).rows[0].value
 const next=[trade,...prior.filter(t=>t.id!==trade.id)].sort((a,b)=>b.at-a.at).slice(0,100)
 await client.query('update render_durable_kv set value=$2::jsonb,updated_at=now() where store_key=$1',[key,JSON.stringify(next)])
}
export function tradeRow(t:MarketTrade):PocketActivityRow{
 const buy=t.kind==='buy'
 return {eventId:t.id,ts:t.at,chain:'polygon',txHash:t.hashes[0],assetSymbol:'pUSD',amount:t.net??t.gross,
  payer:buy?t.wallet:'',recipient:buy?'':t.wallet,source:'polymarket-order',direction:buy?'out':'in',
  paycrestStatus:'confirmed',memo:t.title,marketTrade:t} as PocketActivityRow
}
export function rowTrade(row:PocketActivityRow){
 return (row as PocketActivityRow&{marketTrade?:MarketTrade}).marketTrade
}
export function tradeNotice(t:MarketTrade){
 const title=t.partial?'Prediction partially filled':t.kind==='buy'?'Prediction placed':'Position sold'
 return {title,occurredAt:t.at,body:t.title+' / '+t.outcome+' / '+t.shares+(t.shares==='1'?' share':' shares'),
  path:'/services/predictions/portfolio?tab=activity',tag:'pocket-'+t.id}
}
