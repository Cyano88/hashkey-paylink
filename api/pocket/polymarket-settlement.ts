import {createPublicClient,http,erc20Abi,erc1155Abi,parseAbi,parseEventLogs,type Hex,type TransactionReceipt} from 'viem'
import {cash} from './polymarket-cash.js'
import {exchanges} from './polymarket-credentials.js'
import {confirmedReceipt} from './polymarket-funding-proof.js'
import type {orderEnvelope} from './polymarket-order-signature.js'
import type {Result} from './polymarket-order-reconciliation.js'

type Envelope=ReturnType<typeof orderEnvelope>
type Fills=Extract<Result,{fills:unknown}>['fills']
export type Settlement={grossUnits:string;feeUnits:string;netUnits:string}
const manager='0x006f54f7f9a22e0000cc2ab60031000000ae9fef'
const exchange=exchanges.v2
const abi=parseAbi([
 'event OrderFilled(bytes32 indexed hash,address indexed maker,address indexed taker,uint8 side,uint256 asset,uint256 makerAmount,uint256 takerAmount,uint256 fee,bytes32 builder,bytes32 metadata)',
 'event OrdersMatched(bytes32 indexed hash,address indexed maker,uint8 side,uint256 asset,uint256 makerAmount,uint256 takerAmount)'
])
function check(ok:unknown):asserts ok{if(!ok)throw Error('Settlement not verified')}

// Require the exchange's taker record and both actual wallet movements.
// Never infer a fee from balance changes or the estimate supplied at review.
export function settlementLeg(receipt:TransactionReceipt,hash:Hex,orderHash:Hex,wallet:string,asset:bigint,buy:boolean,quantity:bigint){
 check(receipt.status==='success'&&receipt.transactionHash.toLowerCase()===hash&&quantity>0n)
 const owner=wallet.toLowerCase()
 const logs=receipt.logs
 check(logs.every(l=>!l.removed&&l.transactionHash?.toLowerCase()===hash&&l.blockHash===receipt.blockHash))
 const emitted=(address:string)=>logs.filter(l=>l.address.toLowerCase()===address.toLowerCase())
 const records=parseEventLogs({abi,logs:emitted(exchange),strict:true}).filter(l=>l.args.hash===orderHash)
 const filled=records.find(l=>l.eventName==='OrderFilled')?.args
 const match=records.find(l=>l.eventName==='OrdersMatched')?.args
 check(records.length===2&&filled&&match&&filled.taker.toLowerCase()===exchange)
 const gross=buy?filled.makerAmount:filled.takerAmount
 const fee=filled.fee
 check(gross>0n&&(buy||fee<gross))
 for(const r of [filled,match]){
  check(r.maker.toLowerCase()===owner&&r.side===(buy?0:1)&&r.asset===asset&&
   r.makerAmount===filled.makerAmount&&r.takerAmount===filled.takerAmount)
 }
 check((buy?filled.takerAmount:filled.makerAmount)===quantity)
 const net=buy?gross+fee:gross-fee
 const direction=(from:string,to:string)=>BigInt(Number(to.toLowerCase()===owner)-Number(from.toLowerCase()===owner))
 let dollars=0n,shares=0n
 for(const {args:a} of parseEventLogs({abi:erc20Abi,eventName:'Transfer',logs:emitted(cash.token),strict:true})){
  dollars+=direction(a.from,a.to)*a.value
 }
 for(const log of parseEventLogs({abi:erc1155Abi,logs:emitted(manager),strict:true})){
  if(log.eventName==='TransferSingle'){
   const a=log.args
   if(a.id===asset)shares+=direction(a.from,a.to)*a.value
  }else if(log.eventName==='TransferBatch'){
   const a=log.args
   check(a.ids.length===a.values.length)
   a.ids.forEach((id,i)=>{if(id===asset)shares+=direction(a.from,a.to)*a.values[i]})
  }
 }
 check(dollars===(buy?-net:net)&&shares===(buy?quantity:-quantity))
 return {gross,fee,net}
}

const pending=new Map<Hex,ReturnType<typeof confirmedReceipt>>()
function polygonProof(hash:Hex){
 const prior=pending.get(hash)
 if(prior)return prior
 const promise=confirmedReceipt('credit',hash).finally(()=>pending.delete(hash))
 pending.set(hash,promise)
 return promise
}
export async function verifySettlement(env:Envelope,fills:Fills,proof=polygonProof):Promise<Settlement>{
 const c=env.typed.message.contents,buy=c.side===0
 const legs=new Map<Hex,bigint>()
 for(const f of fills){
  const hash=f.transaction.toLowerCase() as Hex
  check(/^0x[a-f0-9]{64}$/.test(hash)&&!/^0x0+$/.test(hash))
  legs.set(hash,(legs.get(hash)??0n)+BigInt(f.shares))
 }
 check(legs.size)
 let gross=0n,net=0n,fee=0n,shares=0n
 const entries=[...legs]
 for(let i=0;i<entries.length;i+=3){
  await Promise.all(entries.slice(i,i+3).map(async([hash,size])=>{
   const finalized=await proof(hash)
   check(finalized)
   const leg=settlementLeg(finalized.receipt,hash,env.orderHash,c.maker,c.tokenId,buy,size)
   gross+=leg.gross;fee+=leg.fee;net+=leg.net;shares+=size
  }))
 }
 check(buy?net<=BigInt(env.required)&&gross<=c.makerAmount&&shares*c.makerAmount>=gross*c.takerAmount:
   shares<=c.makerAmount&&gross*c.makerAmount>=shares*c.takerAmount)
 return {grossUnits:String(gross),feeUnits:String(fee),netUnits:String(net)}
}

// A price-improved FOK can round to a fractional micro-dollar on the order feed.
// Only accept an entire signed maker amount with independently verified settlement.
export async function recoverFullFill(env:Envelope,hash:Hex,quantity:bigint,proof=polygonProof){
 const c=env.typed.message.contents,buy=c.side===0
 if(quantity<=0n||(buy?quantity<c.takerAmount:quantity!==c.makerAmount))return
 const provisional={id:env.orderHash,transaction:hash,shares:String(quantity),price:'0'}
 const settlement=await verifySettlement(env,[provisional],proof)
 const gross=BigInt(settlement.grossUnits)
 if(buy&&gross!==c.makerAmount)return
 const price=String(gross*1000000n/quantity)
 return {state:'confirmed' as const,settlement,fills:[{...provisional,price}]}
}

async function findSettlement(env:Envelope){
 const url=process.env.POLYMARKET_RPC_URL?.trim()||process.env.POLYGON_RPC_URL?.trim()
 if(!url?.startsWith('https://'))return
 const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:3000})})
 const c=env.typed.message.contents
 const start=c.timestamp/1000n
 const head=await rpc.getBlock({blockTag:'finalized'})
 if(head.number===null||head.timestamp<start)return
 // Locate a small window around signing, including after an app restart. The time
 // estimate only narrows the search. Never use time or balance changes as proof.
 let end=head.number
 if(head.timestamp-start>135n){
  let center=head.number-(head.timestamp-start-60n)*2n/3n
  for(let i=0;i<3;i++){
   if(center<0n||center>head.number)return
   const block=await rpc.getBlock({blockNumber:center})
   const error=start+60n-block.timestamp
   if(error>=-10n&&error<=10n)break
   center+=error*2n/3n
  }
  if(center+49n<head.number)end=center+49n
 }
 if(end<99n)return
 const logs=await rpc.getLogs({address:exchange as Hex,event:abi[1],strict:true,
  args:{hash:env.orderHash,maker:c.maker},fromBlock:end-99n,toBlock:end})
 if(logs.length!==1||logs[0].removed)return
 const {args,transactionHash}=logs[0]
 if(args.hash!==env.orderHash||args.asset!==c.tokenId||args.side!==c.side||args.makerAmount!==c.makerAmount)return
 return recoverFullFill(env,transactionHash,c.side===0?args.takerAmount:args.makerAmount)
}

const searches=new Map<Hex,{until:number;task:ReturnType<typeof findSettlement>}>()
export function recoverSettlement(env:Envelope){
 const now=Date.now(),cached=searches.get(env.orderHash)
 if(cached&&cached.until>now)return cached.task
 for(const [key,value] of searches)if(value.until<=now)searches.delete(key)
 if(searches.size>=128)return Promise.resolve(undefined)
 const entry={until:Infinity,task:findSettlement(env).catch(()=>undefined)}
 searches.set(env.orderHash,entry)
 void entry.task.then(result=>{
  entry.until=Date.now()+(result||now>env.expires+120000?60000:3000)
 })
 return entry.task
}
