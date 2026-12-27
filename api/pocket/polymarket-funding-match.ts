import {polygonUsdc} from './polymarket-withdraw-split.js'
import {intermediate} from './polymarket-funding-wrap.js'
import {marketBlockTag} from './polymarket-finality.js'
import {createPublicClient, getAddress, http, parseAbiItem, type Hex} from 'viem'
import {base,cash} from './polymarket-cash.js'
import type {FundingRoute} from './polymarket-funding-proof.js'

type Prior=FundingRoute&{state:string;source?:Hex;destination?:Hex;bridgeId?:Hex}
const validHash=(v:unknown):v is Hex=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v)
const equal=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase()
const transfer=parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)')

// Only compare fully enumerated history. Unknown or incomplete transfers are never discarded.
export function matchedHistory(page:unknown,r:FundingRoute,history:Prior[],current?:Hex,wrapped=false){
  const data=page as {transactions?:Record<string,unknown>[];nextCursor?:unknown}
  if(!Array.isArray(data?.transactions)||data.nextCursor||data.transactions.length>100)return false
  const [src,dst]=r.reverse?[cash,base]:[base,cash]
  const known=new Map<string,string>()
  for(const prev of history){
    if(prev.state!=='credited'||!equal(prev.target,r.target)||prev.amount!==r.amount)continue
    if(!validHash(prev.source)||!validHash(prev.destination)||!equal(prev.market,r.market))return false
    if(prev.bridgeId&&!validHash(prev.bridgeId))return false
    const id=(prev.bridgeId??prev.destination).toLowerCase()
    if(known.has(id))return false
    known.set(id,prev.bridgeId?(r.reverse?polygonUsdc:intermediate):dst.token)
  }
  if(current){
    if(!validHash(current)||known.has(current.toLowerCase()))return false
    known.set(current.toLowerCase(),wrapped?(r.reverse?polygonUsdc:intermediate):dst.token)
  }
  for(const item of data.transactions){
    if(!item||typeof item.fromChainId!=='string'||typeof item.fromTokenAddress!=='string'||
      typeof item.fromAmountBaseUnit!=='string'||!/^\d+$/.test(item.fromAmountBaseUnit))return false
    if(item.fromChainId!==src.chainId||!equal(item.fromTokenAddress,src.token)||BigInt(item.fromAmountBaseUnit)!==BigInt(r.amount))continue
    if(!validHash(item.txHash))return false
    const expected=known.get(item.txHash.toLowerCase())
    if(!expected||item.toChainId!==(expected===polygonUsdc?'137':dst.chainId)||!equal(item.toTokenAddress,expected)||item.status!=='COMPLETED'||
      !known.delete(item.txHash.toLowerCase()))return false
  }
  return known.size===0
}

export type Evidence={block:bigint;time:number;destinationTime:number;source:Hex}
type Incoming={hash:Hex;from:string;amount:bigint;block:bigint}

export function uniqueSource(route:FundingRoute,e:Evidence,history:Prior[],events:Incoming[]){
  let count=0
  for(const event of events){
    if(String(event.amount)!==route.amount)continue
    if(equal(event.hash,e.source)){
      if(event.block!==e.block||!equal(event.from,route.wallet))return false
      count++
    }else if(!history.some(prev=>prev.state==='credited'&&equal(prev.target,route.target)&&
      equal(prev.source,event.hash)&&equal(prev.wallet,event.from)&&prev.amount===route.amount&&event.block<e.block))return false
  }
  return count===1
}

// One bounded source log query, only after the two receipts and provider history agree.
// A unique match is for display reconciliation only. Never mint or release funds from it.
export async function reconcileSource(route:FundingRoute,e:Evidence,history:Prior[]){
  try{return (await readSource(route,e,history))===true}catch{return false}
}

// A finalized Polygon delivery can be displayed before Base posts its batch.
// Never interpret this result as permission to settle the journal.
export async function fundingMatch(route:FundingRoute,e:Evidence,history:Prior[]){
  try{return await readSource(route,e,history,true)}catch{return false}
}

async function readSource(route:FundingRoute,e:Evidence,history:Prior[],allowDelivery=false){
  const url=route.reverse?(process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL):process.env.PRIVATE_RPC_URL
  if(!url?.startsWith('https://')||e.block<300n||!validHash(e.source)||e.destinationTime<e.time)return false
  const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:5500})})
  const [chain,safe]=await Promise.all([rpc.getChainId(),rpc.getBlock({blockTag:marketBlockTag(route.reverse?137:8453)})])
  if(chain!==(route.reverse?137:8453)||safe.number===null||typeof safe.timestamp!=='bigint')return false
  const behind=safe.number<e.block||Number(safe.timestamp)*1000<e.destinationTime+10000
  if(behind&&(!allowDelivery||route.reverse))return false
  const tip=behind?await rpc.getBlock({blockTag:'latest'}):safe
  if(tip.number===null||tip.number<e.block||typeof tip.timestamp!=='bigint'||Number(tip.timestamp)*1000<e.destinationTime)return false
  const end=tip.number>e.block+1200n?e.block+1200n:tip.number
  if(end!==tip.number){
    const boundary=await rpc.getBlock({blockNumber:end})
    if(Number(boundary.timestamp)*1000<e.destinationTime+10000)return false
  }
  const token=getAddress(route.reverse?cash.token:base.token)
  const logs=await rpc.getLogs({address:token,event:transfer,args:{to:route.target},
    fromBlock:e.block-300n,toBlock:end,strict:false})
  const events:Incoming[]=[]
  for(const log of logs){
    const {from,to,value}=log.args
    if(log.removed||!validHash(log.transactionHash)||log.blockNumber===null||!from||!equal(to,route.target)||
      typeof value!=='bigint'||!equal(log.address,token))return false
    events.push({hash:log.transactionHash,from,amount:value,block:log.blockNumber})
  }
  if(!uniqueSource(route,e,history,events)){
    // A sequencer reorg can re-include the signed transfer at another height.
    if(allowDelivery&&events.some(log=>equal(log.hash,e.source)&&log.block!==e.block))return 'moved' as const
    return false
  }
  return behind?'received' as const:true
}