import {resolveOutcome} from './polymarket-board.js'
import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto'
import {createWalletClient,getAddress,http,maxUint256,recoverTypedDataAddress,type Address} from 'viem'
import {polygon} from 'viem/chains'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'

import type {signedOrder} from './polymarket-order-signature.js'
import {affordableUnits,capacityMarket,checkDepth,reservations,type CheckOrder} from './polymarket-order-check.js'
type Owner={id:string;walletId:string;address:Address}
type Cred={apiKey:string;secret:string;passphrase:string}
type RecordV1={sealed:string}|{attempt:string;until:number}
type Store={read:(key:string)=>Promise<RecordV1|undefined>;write:(key:string,update:(old:RecordV1|undefined)=>RecordV1)=>Promise<RecordV1>}
const store:Store={read:key=>readDurableJson<RecordV1>(key),write:(key,fn)=>mutateDurableJson<RecordV1>(key,fn)}
const host='https://clob.polymarket.com'
function valid(data:Cred){
 if(![data?.apiKey,data?.secret,data?.passphrase].every(v=>typeof v==='string'&&/^[!-~]{1,1024}$/.test(v)))throw Error()
 return {apiKey:data.apiKey,secret:data.secret,passphrase:data.passphrase}
}
function vault(w:Owner,key:string){
 if(!/^[a-f0-9]{64}$/.test(key)||!w.id||!w.walletId)throw Error()
 const binding=JSON.stringify(['pocket:polymarket:clob:137:v1',w.id,w.walletId,getAddress(w.address)])
 const aad=Buffer.from(binding)
 return {
  index:'pocket:polymarket:clob:v1:'+createHash('sha256').update(aad).digest('hex'),
  seal(data:Cred){
   const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv)
   cipher.setAAD(aad)
   const bytes=Buffer.concat([cipher.update(JSON.stringify(valid(data))),cipher.final()])
   return {sealed:Buffer.concat([iv,cipher.getAuthTag(),bytes]).toString('base64')}
  },
  open(row:RecordV1){
   if(!('sealed' in row))throw Error()
   const bytes=Buffer.from(row.sealed,'base64')
   const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),bytes.subarray(0,12))
   decipher.setAAD(aad)
   decipher.setAuthTag(bytes.subarray(12,28))
   return valid(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString()))
  }
 }
}

async function proofHeaders(address:Address,proof:unknown){
 const {timestamp,signature}=(proof??{}) as {timestamp:string;signature:`0x${string}`}
 if(typeof timestamp!=='string'||!/^\d{10}$/.test(timestamp)||Math.abs(Number(timestamp)-Date.now()/1000)>60||
   typeof signature!=='string'||!/^0x[0-9a-fA-F]{130}$/.test(signature))throw Error()
 const recovered=await recoverTypedDataAddress({
   domain:{name:'ClobAuthDomain',version:'1',chainId:137},primaryType:'ClobAuth',
   types:{ClobAuth:[{name:'address',type:'address'},{name:'timestamp',type:'string'},{name:'nonce',type:'uint256'},{name:'message',type:'string'}]},
   message:{address,timestamp,nonce:0n,message:'This message attests that I control the given wallet'},signature})
 if(recovered!==getAddress(address))throw Error()
 return {POLY_ADDRESS:address,POLY_SIGNATURE:signature,POLY_TIMESTAMP:timestamp,POLY_NONCE:'0'}
}

// Read-only collateral snapshot. Neither the caller nor the handset selects a spender or URL.
export const exchanges={
 v2:'0xe3333700ca9d93003f00f0f71f8515005f6c00aa',
 v1:'0xe111180000d2663c0091e4f400237545b87b996b',
 v1Negative:'0xe2222d279d744050d28e00520010520000310f59'
} as const
export type Protocol=keyof typeof exchanges
export function supportedProtocol(value:unknown):value is Protocol{
 return typeof value==='string'&&Object.hasOwn(exchanges,value)
}
function collateralUnits(x:unknown){
 if(typeof x!=='string'||!/^\d{1,78}$/.test(x)||BigInt(x)>=1n<<256n)throw Error('Invalid collateral response')
 return BigInt(x)
}
export async function tradingSnapshot(w:Owner,protocol:Protocol,db=store,request:typeof fetch=fetch,key=process.env.POCKET_POLYMARKET_CREDENTIAL_KEY_V1??'',order?:{wallet:Address;input:CheckOrder;capacity?:boolean;permission?:boolean},depthRead=checkDepth,marketRead=capacityMarket){
 if(!supportedProtocol(protocol))throw Error('Invalid market version')
 const v=vault(w,key)
 const row=await db.read(v.index)
 if(!row||!('sealed' in row))return {state:'setup' as const}
 const data=v.open(row)
 const signer=createWalletClient({account:w.address,chain:polygon,transport:http()})
 const {createL2Headers}=await import('@polymarket/clob-client-v2')
 const signal=AbortSignal.timeout(5500)
 const info=order&&(order.capacity||order.permission)?await marketRead(order.input,request,signal):undefined
 // Resolve the verified outcome once, then read live depth, restrictions,
 // balance and outstanding reservations concurrently for the same instrument.
 const input=order&&!info?order.input:undefined
 const resolved=input&&depthRead===checkDepth?await resolveOutcome(input.ticker,input.outcome):undefined
 const preview=input&&!resolved?await depthRead(input,request):undefined
 const instrument=info??preview??(input&&resolved?{asset:resolved.asset,side:input.side}:undefined)
 if(instrument&&protocol!=='v2')throw Error()
 async function read(path:'/balance-allowance'|'/auth/ban-status/closed-only'|'/data/orders',cursor?:string){
  const signed=await createL2Headers(signer,{key:data.apiKey,secret:data.secret,passphrase:data.passphrase},{method:'GET',requestPath:path})
  if(getAddress(signed.POLY_ADDRESS)!==getAddress(w.address))throw Error()
  const query=path==='/data/orders'?'?next_cursor='+encodeURIComponent(cursor!):path!=='/balance-allowance'?'':instrument?.side==='SELL'
    ?'?asset_type=CONDITIONAL-V2&signature_type=3&token_id='+instrument.asset:'?asset_type=COLLATERAL&signature_type=3'
  const response=await request(host+path+query,{method:'GET',signal,credentials:'omit',redirect:'error',cache:'no-store',
   headers:Object.fromEntries(Object.entries(signed).map(([k,val])=>[k,String(val)]))})
  if(!response.ok)throw Error('Exchange check unavailable')
  return response.json()
 }
 const [depth,cash,restrictions,reserved]=await Promise.all([
   input&&resolved?depthRead(input,request,async()=>resolved):preview,
   read('/balance-allowance'),read('/auth/ban-status/closed-only'),
   instrument&&order?reservations(order.wallet,instrument.asset,instrument.side,cursor=>read('/data/orders',cursor)):0n])
 if(typeof restrictions?.closed_only!=='boolean'||!cash?.allowances||typeof cash.allowances!=='object'||Array.isArray(cash.allowances))throw Error()
 const matching=Object.entries(cash.allowances).filter(([address])=>address.toLowerCase()===exchanges[protocol])
 if(matching.length>1)throw Error()
 const balance=collateralUnits(cash.balance)
 const allowance=matching.length?collateralUnits(matching[0][1]):0n
 if(info){
  if(info.closesAt*1000<=Date.now())throw Error('Market closed')
  const closed=restrictions.closed_only&&info.side==='BUY'
  if(order?.permission){
   // An allowance is independent of the live ask. Order review still checks depth and fees.
   const required=BigInt(info.side==='BUY'?order.input.spend!:order.input.shares!)
   const missing=info.side==='BUY'?allowance!==maxUint256:allowance<required+reserved
   const reason=closed?'closeOnly':balance<required?'insufficient':balance<required+reserved?'reserved':missing?'approval':'checked'
   return {state:'permission' as const,reason}
  }
  return {state:'capacity' as const,...info,closed,units:String(closed?0n:affordableUnits(balance,reserved,info.side,BigInt(info.rate)))}
 }
 if(depth){
  if(Date.now()>=depth.expires)throw Error('Price expired')
  const required=BigInt(depth.required)
  // Exchange V3 requires full pUSD approval even when a partial allowance covers this buy.
  const missing=depth.side==='BUY'?allowance!==maxUint256:allowance<required+reserved
  const reason=restrictions.closed_only&&depth.side==='BUY'?'closeOnly':balance<required?'insufficient':
    balance<required+reserved?'reserved':missing?'approval':'checked'
  return {state:'review' as const,reason,depth,reservedUnits:String(reserved)}
 }
 // This is not spendable balance. Open orders and fees must be checked at review.
 return {state:'checked' as const,protocol,balanceUnits:balance.toString(),approvedUnits:allowance===maxUint256?balance.toString():'0',closedOnly:restrictions.closed_only}
}

// No arbitrary paths or headers. The only write to the exchange is first-time key creation.
export async function marketLogin(w:Owner,proof?:unknown,db=store,request:typeof fetch=fetch,key=process.env.POCKET_POLYMARKET_CREDENTIAL_KEY_V1??''){
 try{
  const v=vault(w,key)
  const row=await db.read(v.index)
  if(row&&'sealed' in row){v.open(row);return 'saved'}
  if(proof===undefined)return 'needed'
  const headers=await proofHeaders(w.address,proof)
  // A short reservation serializes first activation without holding a DB connection during HTTP.
  const attempt=randomBytes(16).toString('hex')
  const claim=await db.write(v.index,old=>old&&('sealed' in old||old.until>Date.now())?old:{attempt,until:Date.now()+20000})
  if('sealed' in claim){v.open(claim);return 'saved'}
  if(claim.attempt!==attempt)return 'busy'
  const send=(path:string,h:Record<string,string>,method='GET')=>request(host+path,{
   method,headers:h,signal:AbortSignal.timeout(4500),redirect:'error',cache:'no-store',credentials:'omit'})
  let res=await send('/auth/derive-api-key',headers)
  if(res.status===400){
   const problem=await res.json()
   if(problem?.error!=='Could not derive api key!')return 'rejected'
   res=await send('/auth/api-key',headers,'POST')
  }
  if(!res.ok)return res.status===403?'denied':'rejected'
  const data=valid(await res.json())
  const {createL2Headers}=await import('@polymarket/clob-client-v2')
  const path='/auth/ban-status/closed-only'
  const signer=createWalletClient({account:w.address,chain:polygon,transport:http()})
  const signed=await createL2Headers(signer,{key:data.apiKey,secret:data.secret,passphrase:data.passphrase},{method:'GET',requestPath:path})
  const check=await send(path,Object.fromEntries(Object.entries(signed).map(([k,val])=>[k,String(val)])))
  if(!check.ok||typeof (await check.json())?.closed_only!=='boolean')return 'unconfirmed'
  const saved=await db.write(v.index,old=>{
   if(!old||!('attempt' in old)||old.attempt!==attempt)throw Error()
   return v.seal(data)
  })
  v.open(saved)
  return 'saved'
 }catch{return 'unavailable'}
}

// Only for the server-owned order journal. Never expose a generic authenticated proxy.
export async function orderTransport(w:Owner,db=store,request:typeof fetch=fetch,key=process.env.POCKET_POLYMARKET_CREDENTIAL_KEY_V1??''){
 const v=vault(w,key),row=await db.read(v.index)
 if(!row||!('sealed' in row))throw Error('Connect your market account.')
 const data=v.open(row)
 const signer=createWalletClient({account:w.address,chain:polygon,transport:http()})
 const {createL2Headers}=await import('@polymarket/clob-client-v2')
 async function send(path:string,query='',body?:string,deadline?:number){
  const method=body?'POST':'GET'
  const signed=await createL2Headers(signer,{key:data.apiKey,secret:data.secret,passphrase:data.passphrase},{method,requestPath:path,body})
  if(getAddress(signed.POLY_ADDRESS)!==getAddress(w.address))throw Error()
  if(deadline!==undefined&&Date.now()>=deadline)return
  return request(host+path+query,{method,body,signal:AbortSignal.timeout(5500),credentials:'omit',redirect:'error',cache:'no-store',
   headers:{'Content-Type':'application/json',...Object.fromEntries(Object.entries(signed).map(([k,val])=>[k,String(val)]))}})
 }
 async function read(path:string,query=''){
  const res=await send(path,query)
  if(!res?.ok)throw Error('Order status unavailable.')
  return res.json()
 }
 return {
  order:(hash:string)=>{
   if(!/^0x[a-f0-9]{64}$/i.test(hash))throw Error()
   return read('/data/order/'+hash)
  },
  trades:(market:string,asset:string,cursor:string)=>read('/data/trades','?'+new URLSearchParams({market,asset_id:asset,next_cursor:cursor})),
  async post(payload:Awaited<ReturnType<typeof signedOrder>>,deadline:number,observe?:(http:number,kind:string)=>void){
   if(!Number.isSafeInteger(deadline)||payload.orderType!=='FOK')throw Error()
   const res=await send('/order','',JSON.stringify({...payload,postOnly:false,owner:data.apiKey}),deadline)
   if(!res)return 'expired' as const
   // Correlate the attempt without logging keys, signatures, wallets or raw response text.
   observe?.(res.status,'response')
   // Only definitive validation failures can close the journal. Duplicates and timeouts require lookup.
   if(res.status===400||res.status===403||res.status===500||res.ok){
    const raw=await res.text()
    let result
    try{result=JSON.parse(raw)}catch{
     if(res.status!==403||!/^\s*(?:<!doctype html|<html|forbidden\s*$|$)/i.test(raw))return
     result={error:'Forbidden'}
    }
    const messages=[result?.error,result?.errorMsg,result?.message].filter(Boolean)
    const message=typeof messages[0]==='string'?messages[0].trim():''
    if([result?.code,...messages].some(m=>typeof m==='string'&&/duplicat/i.test(m))){
     observe?.(res.status,'duplicate')
     return
    }
    const conflict=messages.some(m=>typeof m!=='string'||m.trim()!==message)
    const negative=!!result&&!conflict&&!result.orderID&&!result.orderId&&!result.order_id&&!result.id&&
      result.success!==true&&result.ok!==true&&!result.transactionsHashes?.length&&!result.transactionHashes?.length&&
      !result.tradeIDs?.length&&!result.tradeIds?.length&&!result.status&&!result.takingAmount&&!result.makingAmount
    if(res.status===403){
     if(!negative||!message||/already (?:matched|accepted|posted|filled)/i.test(message)){
      observe?.(403,'ambiguous')
      return
     }
     observe?.(403,/geoblock|restricted (?:region|country)|region.*restricted/i.test(message)?'region-denied':'forbidden')
     return 'rejected' as const
    }
    const explicitFailure=result?.success===false||result?.ok===false
    observe?.(res.status,result?.success===true||result?.ok===true?'acknowledged':conflict?'conflict':message?'unclassified':'unknown')
    // FOK failure can be a documented HTTP 500. Unknown errors (including duplicates)
    // remain pending and are never retried as new orders.
    if(negative&&(res.status===400||res.status===500||explicitFailure)){
     if(message==='FOK_ORDER_NOT_FILLED_ERROR'||/^(?:order couldn't be fully filled[.] )?FOK orders are (?:fully )?filled or killed[.!]?$/i.test(message)||/^there are no matching orders[.!]?$/i.test(message))return 'unfilled' as const
     if(res.status===400&&/^the market is not yet ready to process new orders[.]?$/i.test(message))return 'rejected' as const
     if(res.status===400&&(/^(?:not enough balance \/ allowance|invalid signature)(?:$|[.: ])/i.test(message)||
       /^order (?:0x)?[a-f0-9]{64} is invalid\. (?:Price \([0-9.]+\) breaks minimum tick size rule:|Size \([0-9.]+\) lower than the minimum:)/i.test(message)))return 'rejected' as const
    }
    if(negative&&(res.status===400||explicitFailure)&&
       ['INVALID_ORDER_NOT_ENOUGH_BALANCE','INVALID_ORDER_MIN_SIZE','INVALID_ORDER_MIN_TICK_SIZE'].includes(result.errorMsg??result.error))return 'rejected' as const
   }
  }
 }
}
