import {recoverSettlement,verifySettlement} from './polymarket-settlement.js'
import {saveTrade,tradeReceipt} from './polymarket-trade-receipt.js'
import {createHash,randomUUID} from 'node:crypto'
import {getAddress,type Address,type Hex} from 'viem'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {validCheck,type CheckOrder} from './polymarket-order-check.js'
import {orderEnvelope,signedOrder} from './polymarket-order-signature.js'
import {reconcileOrder,type Result} from './polymarket-order-reconciliation.js'

type Envelope=ReturnType<typeof orderEnvelope>
type Review=Parameters<typeof orderEnvelope>[0]
// Only newer reviews disclose the signed output floor. Older apps retain exact limits.
export function boundedDepth(d:Review['depth']){
 const scale=1000000n,price=BigInt(d.limit),maker=BigInt(d.makerAmount!)
 const buy=d.side==='BUY',step=BigInt(d.bookStep),meta=BigInt(d.metaStep)
 requireOrder(step>=100n&&meta>=100n&&price>0n&&price<scale)
 const precision=(tick:bigint)=>tick===100000n?1000n:tick===10000n?100n:tick===5000n||tick===1000n?10n:1n
 const increment=precision(step>meta?step:meta)
 const delta=price*2n/100n
 let limit=price,output=BigInt(d.takerAmount!)
 for(let move=step;move<=delta;move+=step){
  const p=buy?price+move:price-move
  if(p<=0n||p>=scale||p%meta)continue
  if(buy){
   const qty=maker*scale/p/increment*increment
   // Rounding must not breach the relative cap or the protected share floor.
   if(qty<BigInt(d.minimumUnits!)||maker*scale*100n>qty*price*102n||maker*scale>=qty*(p+100n))continue
   output=qty
  }else{
   if(maker*p%scale)continue
   output=maker*p/scale
  }
  limit=p
 }
 const fee=buy?0n:(maker*BigInt(d.rate)*limit*(scale-limit)+scale**3n-1n)/scale**3n
 requireOrder(output>fee)
 return {...d,quotedLimit:d.limit,limit:String(limit),shares:buy?String(output):d.shares,takerAmount:String(output),minimumReceived:String(output-fee)}
}
type Account={id:string;walletId:string;address:Address;deposit:Address}
type Status=Result|{state:'rejected'|'review'|'signing'|'cancelled'|'expired';reason?:'price'|'verification'|'timeout'}
type Row={device?:true;bounded?:boolean;matched?:Extract<Result,{fills:unknown}>;attempt?:string;input:CheckOrder;packed:string;status:Status}
type Journal={pending:(scope:string)=>Promise<string[]>;read:(key:string)=>Promise<Row|undefined>;update:(key:string,f:(row:Row|undefined)=>Row)=>Promise<Row>}
const queue=(scope:string)=>'pocket:pm-pending:1:'+scope
const durable=(owner:string):Journal=>({
 read:key=>readDurableJson<Row>(key),
 pending:async scope=>Object.keys(await readDurableJson<Record<string,boolean>>(queue(scope))??{}),
 update:(key,f)=>mutateDurableJson<Row>(key,f,async(client,previous,next)=>{
  if(previous?.status.state==='checking'&&'fills' in next.status){
   const receipt=tradeReceipt(next.input,unpack(next),next.status)
   if(receipt)await saveTrade(client,owner,receipt)
  }
  const checking=next.status.state==='checking'
  if((previous?.status.state==='checking')===checking)return
  // The queue and the order are committed together, including when the POST response is lost.
  const [,scope,id]=/^pocket:pm-order:1:([a-f0-9]{64}):([a-f0-9-]{36})$/.exec(key)!
  if(checking)await client.query(
   'insert into render_durable_kv (store_key,value,updated_at) values ($1,$2::jsonb,now()) '+
   'on conflict (store_key) do update set value=render_durable_kv.value || excluded.value,updated_at=now()',
   [queue(scope),JSON.stringify({[id]:true})])
  else await client.query('update render_durable_kv set value=value - $2::text,updated_at=now() where store_key=$1',[queue(scope),id])
 })
})
type Services={
 device?:boolean
 builderCode?:()=>string|undefined
 recoverFill?:typeof recoverSettlement
 settle:typeof verifySettlement
 eligible:(side:CheckOrder['side'])=>Promise<boolean>
 approve:(token:string,owner:string)=>Promise<boolean>
 review:(input:CheckOrder)=>Promise<Review>
 post?:(payload:Awaited<ReturnType<typeof signedOrder>>,deadline:number,observe?:(http:number,kind:string)=>void)=>Promise<'rejected'|'unfilled'|'expired'|void>
 order:(hash:Hex)=>Promise<unknown>
 trades:(market:string,asset:string,cursor:string)=>Promise<unknown>
}
function requireOrder(ok:unknown):asserts ok{if(!ok)throw Error('Review this order again.')}
function unpack(row:Row):Envelope{
 return JSON.parse(row.packed,(_,v)=>v&&typeof v==='object'&&Object.hasOwn(v,'$units')?BigInt(v.$units):v)
}

// Construct per authenticated request from verified wallet links. Never take services or identity from a request body.
export function marketOrders(w:Account,s:Services,db=durable(w.id),clock=Date.now){
 requireOrder(w.id&&w.walletId)
 const scope=createHash('sha256').update(JSON.stringify([w.id,w.walletId,getAddress(w.address),getAddress(w.deposit)])).digest('hex')
 function key(id:string){
  requireOrder(typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id))
  return 'pocket:pm-order:1:'+scope+':'+id
 }
 async function load(id:string){
  const row=await db.read(key(id))
  requireOrder(row)
  return row
 }
 async function advance(id:string,from:Status['state'][],status:Status){
  return (await db.update(key(id),row=>{
   requireOrder(row)
   // Once a fill is journaled, only a verified settlement may consume it.
   // A delayed POST reply or an older lookup can race this transaction.
   if(row.matched&&(!('fills' in status)||!status.settlement))return row
   return from.includes(row.status.state)?{...row,status,matched:undefined}:row
  })).status
 }
 async function review(input:CheckOrder,toleranceBps?:200,attributed?:true,device?:true){
  requireOrder(!!device===!!s.device)
  const builder=s.builderCode?.()
  if(s.builderCode)requireOrder(attributed===true&&builder&&/^0x[0-9a-f]{64}$/i.test(builder)&&!/^0x0+$/.test(builder))
  requireOrder(validCheck(input)&&(input.side==='SELL'||!!input.spend))
  requireOrder(await s.eligible(input.side)===true)
  const checked=await s.review(input)
  if(checked.reason==='approval')return {state:'permissionRequired' as const,side:input.side}
  const depth=toleranceBps===200&&checked.reason==='checked'?boundedDepth(checked.depth):checked.depth
  const env=orderEnvelope({...checked,depth},w.address,w.deposit,clock(),builder as Hex|undefined)
  const c=env.typed.message.contents
  requireOrder(checked.depth.side===input.side&&String(c.makerAmount)===(input.spend??input.shares))
  const packed=JSON.stringify(env,(_,v)=>typeof v==='bigint'?{$units:String(v)}:v)
  const id=randomUUID()
  await db.update(key(id),old=>{requireOrder(!old);return {input,packed,...(device&&{device}),bounded:toleranceBps===200,status:{state:'review'}}})
  return {state:'review' as const,id,depth,...(device&&{device}),...(device&&toleranceBps===200&&{circleOnly:true as const}),builder:c.builder,expires:env.expires}
 }
 async function authorize(id:string,token:string){
  const row=await load(id),env=unpack(row)
  requireOrder(!!row.device===!!s.device&&row.status.state==='review'&&clock()<env.expires&&await s.eligible(row.input.side)===true)
  // A device quote with a signed output floor can go straight to Circle.
  // This step only releases signing parameters. Submit verifies the signature
  // against the stored order and linked signer before a single-use handoff.
  if(token==='')requireOrder(row.device===true&&row.bounded===true&&s.device===true)
  else requireOrder(await s.approve(token,w.id)===true)
  await db.update(key(id),current=>{
   requireOrder(current?.status.state==='review'&&clock()<env.expires)
   return {...current,status:{state:'signing'}}
  })
  return env.circleData
 }
 async function submit(id:string,signature:Hex):Promise<Status|{state:'handoff';deadline:number;orderHash:Hex}>{
  const row=await load(id)
  if(row.status.state!=='signing')return row.status
  const env=unpack(row)
  if(!!row.device!==!!s.device||clock()>=env.expires)return advance(id,['signing'],{state:'expired'})
  requireOrder(await s.eligible(row.input.side)===true)
  let fresh:Review,body:Awaited<ReturnType<typeof signedOrder>>
  let reason:'price'|'verification'='verification'
  try{
   fresh=await s.review(row.input)
   if(fresh.reason==='checked'&&fresh.depth.asset===String(env.typed.message.contents.tokenId)&&
      (row.input.side==='BUY'?BigInt(fresh.depth.limit)>BigInt(env.limit):BigInt(fresh.depth.limit)<BigInt(env.limit)))reason='price'
   body=await signedOrder(env,signature,fresh,w.address,w.deposit,clock())
  }catch(error){
   // No exchange request was made. Never clear a concurrently claimed submission.
   if(row.bounded)return advance(id,['signing'],{state:'expired',reason:clock()>=env.expires?'timeout':reason})
   throw error
  }
  const deadline=Math.min(env.expires,fresh.depth.expires)
  // Exactly one transaction can consume the signing state. Never retry a POST after this point.
  const attempt=randomUUID()
  const claimed=await db.update(key(id),current=>{
   requireOrder(current)
   if(current.status.state!=='signing')return current
   if(clock()>=deadline)return {...current,status:{state:'expired'}}
   return {...current,attempt,status:{state:'checking'}}
  })
  if(claimed.attempt!==attempt)return claimed.status
  // Only the winner of the atomic claim may deliver the authorization. No server
  // order POST, reusable credentials or arbitrary URLs cross this boundary.
  if(row.device)return {state:'handoff',deadline,orderHash:env.orderHash}
  const started=clock()
  let http=0,kind='transport'
  try{
   requireOrder(s.post)
   const outcome=await s.post(body,deadline,(code,category)=>{http=code;kind=category})
   if(outcome){
    if(http!==403)kind=outcome
    return advance(id,['checking'],{state:outcome})
   }
  }catch{/* A missing acknowledgment must never cause a second POST. */}
  finally{console.info('[pm-order]',{attempt,http,kind,ms:clock()-started})}
  return claimed.status
 }
 async function status(id:string):Promise<Status|{state:'unverified'}>{
  const row=await load(id),env=unpack(row)
  if(row.status.state!=='checking'){
   if(clock()>=env.expires&&['signing','review'].includes(row.status.state))return advance(id,['review','signing'],{state:'expired'})
   return row.status
  }
  // A closed round cannot prove rejection. Preserve the journal and late settlement path.
  const unresolved=()=>clock()>=env.closesAt*1000&&!row.matched?{state:'unverified' as const}:row.status
  // A lost venue response must never trigger another POST. Reuse the same atomic
  // receipt writer as normal settlement and only recover orders claimed for submit.
  async function resolveMissing(){
   if(row.attempt&&s.recoverFill){
    const verified=await s.recoverFill(env).catch(()=>undefined)
    if(verified)return advance(id,['checking'],verified)
   }
   return unresolved()
  }
  let result:Result|undefined
  try{
   result=row.matched??await reconcileOrder(env,await s.order(env.orderHash),cursor=>s.trades(env.condition,String(env.typed.message.contents.tokenId),cursor))
   if('fills' in result){
    const matched=result
    if(!row.matched){
     const latest=await db.update(key(id),current=>{
      requireOrder(current)
      return current.status.state==='checking'&&!current.matched?{...current,matched}:current
     })
     if(latest.status.state!=='checking')return latest.status
     result=latest.matched!
    }
    result={...result,settlement:await s.settle(env,result.fills)}
   }
  }catch{
   // Settlement RPC failure after a matched fill is still pending settlement.
   return result&&'fills' in result?row.status:resolveMissing()
  }
  if(result.state==='checking')return resolveMissing()
  return advance(id,['checking'],result)
 }
 async function recover(){
  const ids=await db.pending(scope)
  // Rotate a bounded pair to avoid a stuck order starving later attempts. No order creation or signing here.
  const offset=ids.length?Math.floor(clock()/15000)%ids.length:0
  const selected=ids.slice(offset).concat(ids.slice(0,offset)).slice(0,2)
  const items=await Promise.all(selected.map(async id=>{
   const state=(await status(id)).state
   return {id,state}
  }))
  return {items}
 }
 async function receipt(id:string){
  const row=await load(id)
  return 'fills' in row.status?tradeReceipt(row.input,unpack(row),row.status):undefined
 }
 return {review,authorize,submit,status,recover,receipt,cancel:(id:string)=>advance(id,['review','signing'],{state:'cancelled'})}
}

// Build only after the setup handler re-verifies the linked Circle signer and deployed deposit wallet.
// No default eligibility decision. The caller must implement the venue's end-user policy.
export async function verifiedMarketOrders(w:Account,eligible:Services['eligible'],approve:Services['approve'],device=false){
 const {orderTransport,tradingSnapshot}=await import('./polymarket-credentials.js')
 const transport=await orderTransport(w)
 return marketOrders(w,{
  // A device journal receives read access only; the server cannot fall back to POST.
  order:transport.order,trades:transport.trades,...(!device&&{post:transport.post}),
  eligible,approve,settle:verifySettlement,recoverFill:recoverSettlement,device,
  builderCode:()=>process.env.POLYMARKET_BUILDER_CODE?.trim(),
  async review(input){
   const result=await tradingSnapshot(w,'v2',undefined,undefined,undefined,{wallet:w.deposit,input})
   if(result.state==='review'&&input.side==='SELL'){
    if(result.reason==='insufficient')throw Error('SELL_BALANCE')
    if(result.reason==='reserved')throw Error('SELL_RESERVED')
   }
   requireOrder(result.state==='review'&&(result.reason==='checked'||result.reason==='approval'))
   return result
  }
 })
}
