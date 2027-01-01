import {polygonCalls} from '../../src/pocket/lib/polygonPredict.js'
import {polygonQuote,polygonSettlement} from './polymarket-polygon.js'
import {splitCandidate,splitReceipt} from './polymarket-withdraw-split.js'
import {randomUUID} from 'node:crypto'
import {createPublicClient,http,parseAbi,encodeFunctionData,erc20Abi,getAddress,zeroAddress,recoverTypedDataAddress,type Address,type Hex} from 'viem'
import {BuilderConfig} from '@polymarket/builder-signing-sdk'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {quoteDetails,cash,base,bridgeRequest,cashDependencies} from './polymarket-cash.js'
import {marketBalance} from './polymarket-balance.js'
import {followMarketDelivery,bridgePage,confirmedReceipt,creditCandidate,verifyMovement,type FundingRoute} from './polymarket-funding-proof.js'
import {matchedHistory,reconcileSource} from './polymarket-funding-match.js'
import {consumePocketPaymentApproval} from './payment-security.js'

type Account={polygonWallet?:Address;owner:Address;market:Address;base:Address}
type Stage='review'|'sign'|'submitting'|'submitted'|'sent'|'credited'|'failed'
type Job=Account&{polygon?:boolean;observed?:{at:number;txHash:Hex;creditedUnits:string};reads?:number;bridgeId?:Hex;exitId?:Hex;reference?:Hex;failure?:'deadline'|'deadline_rejected';id:string;amount:string;feeUsdUnits?:string;minimumUnits?:string;estimate:string;expires:number;state:Stage;target?:Address;nonce?:string;deadline?:string;relayId?:string;source?:Hex;destination?:Hex;creditedAt?:number;credited?:string;after?:number}
type DB={current?:Job;history:Job[]}
const key=(id:string)=>'pocket:polymarket:withdraw:v1:'+id
const relay='https://relayer-v2.polymarket.com'
const factory='0x00000000000Fb5C9ADea0298D729A0CB3823Cc07'
function check(v:unknown):asserts v{if(!v)throw Error('Check withdrawal')}
const units=(v:unknown):v is string=>typeof v==='string'&&/^[1-9]\d{0,17}$/.test(v)
// Polymarket ts-sdk packages/client/src/actions/gasless.ts. This is independent of quote expiry.
export const walletDeadlineSeconds=600
export class RelayRefused extends Error {}
class DeadlineRejected extends RelayRefused {}
// Keep only normalized constraints. Never retain upstream text, addresses or signatures.
export function deadlineDetail(message:string){
 const limit=message.match(/\b(\d{1,5})\s*(seconds?|minutes?|secs?|mins?|s|m)\b/i)
 const seconds=limit?Number(limit[1])*(/^m/i.test(limit[2])?60:1):undefined
 const kind=/too short|too close|minimum|at least/i.test(message)?'short':
   /too long|too far|maximum|at most/i.test(message)?'long':
   /expired|past/i.test(message)?'expired':'invalid'
 return {kind,seconds}
}
async function json(url:string,opts:RequestInit={}){
 const res=await fetch(url,{...opts,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(7000)})
 if(!res.ok&&url===relay+'/submit'){
  // Never log payloads, signatures, headers, or raw provider error text.
  const message=(await res.text().catch(()=>'')).slice(0,512)
  const reason=['signature','nonce','deadline','expired','quota','rate limit','unauthorized','invalid payload','insufficient','revert','restricted'].find(k=>message.toLowerCase().includes(k))??'unknown'
  const detail=reason==='deadline'?deadlineDetail(message):undefined
  console.warn('market-withdraw-rejected',{status:res.status,reason,detail})
  if(res.status===401||res.status===403)throw new RelayRefused()
  if(res.status===400&&reason==='deadline')throw new DeadlineRejected()
 }
 check(res.ok)
 return res.json()
}
export async function expiredUnused(market:Address,nonce:string,deadline:string){
 const url=process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL
 if(!url?.startsWith('https://')||!/^\d+$/.test(nonce)||!/^\d+$/.test(deadline))return false
 const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:4500})})
 if(await rpc.getChainId()!==137)return false
 const head=await rpc.getBlock({blockTag:'finalized'})
 if(head.number===null||head.timestamp<=BigInt(deadline))return false
 const value=await rpc.readContract({address:market,abi:parseAbi(['function nonce() view returns (uint256)']),functionName:'nonce',blockNumber:head.number})
 return value===BigInt(nonce)
}
const deps={
 expiredUnused,
 now:Date.now,uuid:randomUUID,approve:consumePocketPaymentApproval,balance:marketBalance,
 minimum:cashDependencies.cashMinimum,quote:cashDependencies.quote,
 read:(id:string)=>readDurableJson<DB>(key(id)),
 update:(id:string,fn:(db:DB)=>DB)=>mutateDurableJson<DB>(key(id),db=>fn(db??{history:[]})),
 address:async(a:Account)=>{
   const code=process.env.POLYMARKET_BUILDER_CODE
   check(code&&/^0x[0-9a-f]{64}$/i.test(code)&&!/^0x0+$/.test(code))
   const result=await json('https://bridge.polymarket.com/withdraw',{method:'POST',headers:{'Content-Type':'application/json','X-Builder-Code':code},
    body:JSON.stringify({address:a.market,toChainId:base.chainId,toTokenAddress:base.token,recipientAddr:a.base})})
   return getAddress(result.address.evm)
 },
 nonce:async(owner:Address)=>(await json(relay+'/nonce?address='+owner+'&type=WALLET')).nonce as string,
 prepare:async(body:string)=>{
   const key=process.env.POLYMARKET_BUILDER_API_KEY?.trim(),secret=process.env.POLYMARKET_BUILDER_SECRET?.trim(),passphrase=process.env.POLYMARKET_BUILDER_PASSPHRASE?.trim()
   check(key&&secret&&passphrase)
   const headers=await new BuilderConfig({localBuilderCreds:{key,secret,passphrase}}).generateBuilderHeaders('POST','/submit',body)
   check(headers?.POLY_BUILDER_SIGNATURE)
   return ()=>json(relay+'/submit',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body})
 },
 lookup:(id:string)=>json(relay+'/transaction?id='+encodeURIComponent(id)),
 splitReceipt,page:bridgePage,receipt:confirmedReceipt,linked:reconcileSource
}
// Internal transport shared with fixed-scope trading approvals.
export const depositRelay={nonce:deps.nonce,prepare:deps.prepare,lookup:deps.lookup,factory}

function route(j:Job):FundingRoute{
 check(j.target)
 return {reverse:true,wallet:j.market,market:j.base,target:j.target,amount:j.amount}
}
function history(db:DB){return db.history.filter(j=>j.state==='credited').map(j=>({...j,...route(j)}))}
export function batch(j:Job){
 check(j.target&&j.deadline&&j.nonce)
 const calls=j.polygon?polygonCalls(false,{...j,wallet:j.polygonWallet!,minimumUnits:j.minimumUnits!}):[{target:getAddress(cash.token),value:'0',data:encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[j.target,BigInt(j.amount)]})}]
 return {domain:{name:'DepositWallet',version:'1',chainId:137,verifyingContract:j.market},primaryType:'Batch' as const,
  types:{Call:[{name:'target',type:'address'},{name:'value',type:'uint256'},{name:'data',type:'bytes'}],
  Batch:[{name:'wallet',type:'address'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'},{name:'calls',type:'Call[]'}]},
  message:{wallet:j.market,nonce:j.nonce,deadline:j.deadline,calls}}
}
function presentWithdrawal(j:Job,now:number){
 return {...(j.polygon?{polygon:true}:{}),id:j.id,state:j.state,amountUnits:j.amount,estimatedReceiveUnits:j.estimate,...(j.feeUsdUnits&&{feeUsdUnits:j.feeUsdUnits}),...(j.minimumUnits&&{minimumUnits:j.minimumUnits}),expires:j.expires,
  ...((j.state==='submitted'||j.state==='sent')&&j.after!==undefined&&{retryAfterMs:Math.max(0,j.after-now)}),
  ...(j.state==='failed'&&j.failure&&{failure:j.failure}),
  ...(j.state==='credited'&&{at:j.creditedAt,creditedUnits:j.credited,txHash:j.destination,sourceHash:j.source,matchKind:'reconciled'})}
}
export function withdrawals(overrides:Partial<typeof deps>={}){
 const d={...deps,...overrides}
 const view=(j:Job)=>presentWithdrawal(j,d.now())
 async function current(user:string,a:Account,id:string){
  const db=await d.read(user),j=db?.current
  check(j&&j.id===id&&j.market===a.market&&j.base===a.base&&(!j.polygon||!!j.polygonWallet&&j.polygonWallet===a.polygonWallet)&&j.owner===a.owner)
  return {db,j}
 }
 async function update(user:string,j:Job,patch:Partial<Job>){
  const db=await d.update(user,s=>{
   check(s.current?.id===j.id&&s.current.state===j.state&&s.current.after===j.after)
   return {...s,current:{...s.current,...patch}}
  })
  if((patch.state==='credited'||patch.observed)&&db.current&&d.update===deps.update){
   const saved=db.current
   void import('./polymarket-activity.js').then(m=>m.notifyMarketCredit(user,'withdraw',saved)).catch(()=>{})
  }
  return db.current!
 }
 async function review(user:string,a:Account,amount:string){
  check(units(amount))
  const [minimum,available]=await Promise.all([a.polygonWallet?1:d.minimum(),d.balance(a.market)])
  check(BigInt(amount)>=BigInt(Math.ceil(minimum*1e6))&&BigInt(available)>=BigInt(amount))
  if(a.polygonWallet){
   const quote=await polygonQuote(false,amount)
   const job:Job={...a,...quote,amount,id:d.uuid(),state:'review'}
   polygonCalls(false,{...job,wallet:a.polygonWallet,minimumUnits:quote.minimumUnits})
   const result=await d.update(user,s=>{
    const prev=s.current
    check(!prev||['review','failed','credited','sign'].includes(prev.state))
    return {current:job,history:prev?.state==='credited'?[prev,...s.history]:s.history}
   })
   return view(result.current!)
  }
  const q=await d.quote(bridgeRequest('withdraw',amount,a))
  check(units(q.estToTokenBaseUnit)&&typeof q.quoteId==='string'&&q.quoteId.trim())
  const result=await d.update(user,s=>{
    const prev=s.current
    check(!prev||['review','failed','credited'].includes(prev.state)||prev.state==='sign')
    return {history:prev?.state==='credited'?[prev,...s.history]:s.history,current:{...a,amount,estimate:q.estToTokenBaseUnit,...quoteDetails(q),id:d.uuid(),expires:d.now()+30000,state:'review'}}
  })
  return view(result.current!)
 }
 async function authorize(user:string,a:Account,id:string,proof:string){
  const {db,j}=await current(user,a,id)
  check(!!j.polygon===!!a.polygonWallet&&j.state==='review'&&j.expires>d.now()&&proof&&await d.approve(proof,user))
  if(j.polygon){
   const [available,nonce]=await Promise.all([d.balance(a.market),d.nonce(a.owner)])
   check(BigInt(available)>=BigInt(j.amount)&&/^\d{1,78}$/.test(nonce)&&j.expires>d.now()+5000)
   const signed=await update(user,j,{target:j.polygonWallet,nonce,deadline:String(Math.floor(j.expires/1000)),state:'sign'})
   return {...view(signed),typedData:batch(signed),target:j.polygonWallet}
  }
  // Start address resolution only after proof consumption. Keep all checks before signing.
  const [available,nonce,{target,page}]=await Promise.all([d.balance(a.market),d.nonce(a.owner),(async()=>{
   const target=getAddress(await d.address(a))
   check(![zeroAddress,a.owner,a.base,a.market,getAddress(cash.token),getAddress(base.token),getAddress(factory)].includes(target))
   return {target,page:await d.page(target)}
  })()])
  check(BigInt(available)>=BigInt(j.amount)&&j.expires>d.now())
  check(typeof nonce==='string'&&/^\d{1,78}$/.test(nonce)&&matchedHistory(page,route({...j,target}),history(db))&&j.expires>d.now())
  const signed=await update(user,j,{target,nonce,deadline:String(Math.floor(d.now()/1000)+walletDeadlineSeconds),state:'sign'})
  return {...view(signed),typedData:batch(signed),target}
 }
 async function submit(user:string,a:Account,id:string,signature:Hex){
  const {j}=await current(user,a,id)
  check(j.state==='sign'&&j.deadline&&/^\d{1,10}$/.test(j.deadline)&&/^0x[0-9a-f]{130}$/i.test(signature))
  const data=batch(j)
  if(signature.endsWith('00')||signature.endsWith('01'))signature=(signature.slice(0,-2)+(signature.endsWith('00')?'1b':'1c')) as Hex
  check(getAddress(await recoverTypedDataAddress({...data,signature}))===a.owner)
  const body=JSON.stringify({type:'WALLET',from:a.owner,to:factory,nonce:j.nonce,signature,
   depositWalletParams:{depositWallet:a.market,deadline:j.deadline,calls:data.message.calls}})
  if(Number(j.deadline)*1000<=d.now()+5000)return view(await update(user,j,{state:'failed',failure:'deadline'}))
  const [nonce,available]=await Promise.all([d.nonce(a.owner),d.balance(a.market)])
  check(nonce===j.nonce&&BigInt(available)>=BigInt(j.amount))
  const send=await d.prepare(body)
  if(Number(j.deadline)*1000<=d.now()+5000)return view(await update(user,j,{state:'failed',failure:'deadline'}))
  const reserved=await update(user,j,{state:'submitting'})
  try{
   const relayId=(await send()).transactionID
   check(typeof relayId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(relayId))
   return view(await update(user,reserved,{state:'submitted',relayId}))
  }catch(error){
   if(error instanceof DeadlineRejected)return view(await update(user,reserved,{state:'failed',failure:'deadline_rejected'}))
   console.warn('market-withdraw-unconfirmed',error instanceof Error&&error.name==='TimeoutError'?'timeout':'missing-relay-id')
   return view(reserved)
  }
 }
 async function status(user:string,a:Account,id:string){
  const {db,j}=await current(user,a,id)
  if(j.state==='submitting'&&j.deadline&&j.nonce&&Number(j.deadline)*1000<d.now()&&(j.after??0)<=d.now()){
   const reserved=await update(user,j,{after:d.now()+30000})
   const unused=await d.expiredUnused(j.market,j.nonce,j.deadline).catch(()=>false)
   return view(unused?await update(user,reserved,{state:'failed',failure:'deadline'}):reserved)
  }
  if(!['submitted','sent'].includes(j.state)||(j.after??0)>d.now())return view(j)
  const reads=(j.reads??0)+1
  const r=await update(user,j,{reads,after:d.now()+(reads<=2?6500:15000)})
  let source=r.source
  if(!source){
   const rows=await d.lookup(r.relayId!)
   const row=Array.isArray(rows)&&rows.find(x=>x.transactionID===r.relayId)
   if(!row)return view(r)
   if(['STATE_FAILED','STATE_INVALID'].includes(row.state))return view(await update(user,r,{state:'failed'}))
   if(row.state!=='STATE_CONFIRMED'||!/^0x[0-9a-f]{64}$/i.test(row.transactionHash))return view(r)
   source=row.transactionHash as Hex
  }
  if(r.polygon){
   const result=await d.receipt('credit',source)
   if(!result||result.provisional)return view(r)
   if(result.receipt.status==='reverted')return view(await update(user,r,{state:'failed',source}))
   check(!db.history.some(old=>old.source?.toLowerCase()===source.toLowerCase()))
   const receipt=polygonSettlement(false,{...r,wallet:r.polygonWallet!,minimumUnits:r.minimumUnits!},source,result.receipt)
   return view(await update(user,r,{state:'credited',source,destination:source,credited:receipt.credited,creditedAt:result.time}))
  }
  const path=route(r),proof=await d.receipt('credit',source)
  if(!proof||!verifyMovement(proof.receipt,source,path,'source'))return view(r)
  const debit=r.state==='sent'?r:await update(user,r,{state:'sent',source})
  const page=await d.page(path.target)
  const direct=creditCandidate(page,path,proof.time),past=history(db)
  const pair=direct?undefined:splitCandidate(page,path,proof.time,past)
  const key=direct??pair?.bridgeId
  if(!key||!matchedHistory(page,path,past,key,!!pair))return view(debit)
  const split=pair?await d.splitReceipt(path,proof.receipt.blockNumber,pair,past):undefined
  const dest=direct??split?.destination
  if(!dest||past.some(x=>x.destination?.toLowerCase()===dest.toLowerCase()||x.source?.toLowerCase()===source!.toLowerCase()))return view(debit)
  const credit=await d.receipt('source',dest,'observeWithdrawal')
  const credited=credit&&verifyMovement(credit.receipt,dest,path,'credit')
  if(!credit||!credited||credit.time<proof.time||(pair&&Math.abs(credit.time-pair.time)>90000)||!await d.linked(path,{source,time:proof.time,block:proof.receipt.blockNumber,destinationTime:credit.time},past))return view(debit)
  if(credit.provisional){
   // Store only a matched delivery. Keep the send lock and final ledger state
   // unchanged. Push & Activity use this same transaction ID through settlement.
   if(!debit.observed||debit.observed.txHash!==dest||debit.observed.creditedUnits!==credited||debit.observed.at!==credit.time){
    await update(user,debit,{observed:{at:credit.time,txHash:dest,creditedUnits:credited}})
   }
   if(d.update===deps.update)followMarketDelivery(id,()=>status(user,a,id))
   return {...view(debit),delivery:{at:credit.time,creditedUnits:credited,sourceHash:source,txHash:dest}}
  }
  return view(await update(user,debit,{...split,observed:undefined,state:'credited',creditedAt:credit.time,destination:dest,credited}))
 }
 async function pending(user:string,a:Account){
  const j=(await d.read(user))?.current
  if(!j||!['submitting','submitted','sent'].includes(j.state))return null
  const {j:active}=await current(user,a,j.id)
  if(active.state==='submitting'&&Number(active.deadline)*1000<d.now()){
   const result=await status(user,a,active.id).catch(()=>view(active))
   return result.state==='failed'?null:result
  }
  return view(active)
 }
 return {review,authorize,submit,status,pending}
}
