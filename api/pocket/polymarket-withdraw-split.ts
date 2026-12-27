import {createPublicClient,encodeAbiParameters,getAddress,http,parseAbiItem,zeroAddress,type Hex} from 'viem'
import {base,cash} from './polymarket-cash.js'
import {intermediate} from './polymarket-funding-wrap.js'
import type {FundingRoute} from './polymarket-funding-proof.js'

export const polygonUsdc='0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359'
const transfer=parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)')
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase()
const id=(x:unknown):x is Hex=>typeof x==='string'&&/^0x[0-9a-f]{64}$/i.test(x)&&BigInt(x)!==0n
type Pair={bridgeId:Hex;exitId:Hex;time:number}
type Prior={bridgeId?:Hex;exitId?:Hex;destination?:Hex;reference?:Hex}

// Status identifies requests, not necessarily on-chain receipts. Only accept the
// observed pUSD -> Polygon USDC, then Polygon USDC.e -> Base USDC route.
export function splitCandidate(page:unknown,r:FundingRoute,start:number,past:Prior[]):Pair|undefined{
 const p=page as {transactions?:Record<string,unknown>[];nextCursor?:unknown}
 if(!r.reverse||!Number.isSafeInteger(start)||!Array.isArray(p?.transactions)||p.nextCursor||p.transactions.length>100)return
 const rows=p.transactions.filter(x=>x&&x.fromChainId==='137'&&x.fromAmountBaseUnit===r.amount&&
  Number.isSafeInteger(x.createdTimeMs)&&Number(x.createdTimeMs)>=start)
 const first=rows.filter(x=>same(x.fromTokenAddress,cash.token)&&x.toChainId==='137'&&same(x.toTokenAddress,polygonUsdc))
 const last=rows.filter(x=>same(x.fromTokenAddress,intermediate)&&x.toChainId===base.chainId&&same(x.toTokenAddress,base.token))
 if(first.length!==1||last.length!==1)return
 const [a]=first,[b]=last
 const time=Number(b.createdTimeMs)
 if(a.status!=='COMPLETED'||b.status!=='COMPLETED'||time<Number(a.createdTimeMs)||time-start>180000)return
 const bridgeId=a.txHash,exitId=b.txHash
 if(!id(bridgeId)||!id(exitId)||same(bridgeId,exitId)||past.some(x=>[x.bridgeId,x.exitId,x.destination].some(h=>same(h,bridgeId)||same(h,exitId))))return
 return {bridgeId,exitId,time}
}

// The bridge embeds the same reference after the Polygon call arguments and
// the Base USDC transferFrom arguments. Never infer a match from price or time alone.
export function originReference(input:Hex,r:FundingRoute){
 const fields=encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint256'}],
  [r.target,getAddress(intermediate),BigInt(r.amount)])
 const parts=input.toLowerCase().split('e8017952'+fields.slice(2).toLowerCase())
 if(parts.length!==2||parts[0].length%2)return
 const ref='0x'+parts[1].slice(0,64)
 if(id(ref))return ref
}
export function matchesPayout(input:Hex,from:string,to:string,value:bigint,ref:Hex){
 if(!id(ref)||same(from,zeroAddress)||value<=0n)return false
 const fields=encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint256'}],[getAddress(from),getAddress(to),value])
 return same(input,'0x23b872dd'+fields.slice(2)+ref.slice(2))
}
function client(url:string){
 return createPublicClient({transport:http(url,{retryCount:0,timeout:5000})})
}
export async function splitReceipt(r:FundingRoute,block:bigint,pair:Pair,past:Prior[]){
 const polygonUrl=process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL,baseUrl=process.env.PRIVATE_RPC_URL
 if(!r.reverse||!polygonUrl?.startsWith('https://')||!baseUrl?.startsWith('https://'))return
 const polygon=client(polygonUrl),evm=client(baseUrl)
 // Discover candidates only. The receipt verifier checks both chains, block hashes and finality.
 const [tip,head]=await Promise.all([polygon.getBlock({blockTag:'finalized'}),evm.getBlock({blockTag:'latest'})])
 if(tip.number===null||head.number===null||tip.number<block||Number(head.timestamp)*1000<pair.time-10000)return
 const exits=await polygon.getLogs({address:getAddress(intermediate),event:transfer,args:{from:r.target},
  fromBlock:block,toBlock:tip.number<block+120n?tip.number:block+120n,strict:true})
 const out=exits.filter(l=>!l.removed&&String(l.args.value)===r.amount)
 if(out.length!==1||!id(out[0].transactionHash))return
 const tx=await polygon.getTransaction({hash:out[0].transactionHash})
 if(tx.blockHash!==out[0].blockHash||tx.hash!==out[0].transactionHash)return
 const reference=originReference(tx.input,r)
 if(!reference||past.some(x=>same(x.reference,reference)))return

 // Bound the log query on reopen. Use timestamps to locate old payments without
 // assuming a constant Base block interval. Recent payments require no search.
 let end=head.number,low=0n
 if(Number(head.timestamp)*1000>pair.time+90000){
  while(end-low>300n){
   const mid=(low+end)/2n
   const b=await evm.getBlock({blockNumber:mid})
   if(Number(b.timestamp)*1000<pair.time+60000)low=mid
   else end=mid
  }
 }
 const logs=await evm.getLogs({address:getAddress(base.token),event:transfer,args:{to:r.market},
   fromBlock:end>1400n?end-1400n:0n,toBlock:end,strict:true})
 const possible=logs.filter(l=>!l.removed&&l.args.value>0n&&l.args.value<=BigInt(r.amount)&&id(l.transactionHash)&&
   !past.some(x=>same(x.destination,l.transactionHash)))
 if(!possible.length||possible.length>8)return
 const matches=await Promise.all(possible.map(async l=>{
  const payout=await evm.getTransaction({hash:l.transactionHash})
  if(payout.hash===l.transactionHash&&payout.blockHash===l.blockHash&&same(payout.to,base.token)&&
     matchesPayout(payout.input,l.args.from,r.market,l.args.value,reference))return l.transactionHash
 }))
 const hits=matches.filter((h):h is Hex=>!!h)
 if(hits.length===1)return {destination:hits[0],reference,bridgeId:pair.bridgeId,exitId:pair.exitId}
}
