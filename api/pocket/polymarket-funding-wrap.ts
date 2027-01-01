import {createPublicClient,erc20Abi,getAddress,http,parseAbiItem,parseEventLogs,zeroAddress,type Hex,type TransactionReceipt} from 'viem'
import {base,cash} from './polymarket-cash.js'
import {verifyMovement,type FundingRoute} from './polymarket-funding-proof.js'

export const intermediate='0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174'
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase()
const hash=(v:unknown):v is Hex=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v)

// Some bridge histories identify the two requests, not the transaction that minted pUSD.
export function wrapCandidate(page:unknown,r:FundingRoute,start:number){
 const p=page as {transactions?:Record<string,unknown>[];nextCursor?:unknown}
 if(r.reverse||!Array.isArray(p?.transactions)||p.nextCursor||p.transactions.length>100)return
 const rows=p.transactions.filter(x=>x&&x.toChainId==='137'&&same(x.toTokenAddress,intermediate)&&
   Number.isSafeInteger(x.createdTimeMs)&&Number(x.createdTimeMs)>=start)
 const first=rows.filter(x=>x.fromChainId===base.chainId&&same(x.fromTokenAddress,base.token)&&x.fromAmountBaseUnit===r.amount)
 if(first.length!==1)return
 const a=first[0]
 const second=rows.filter(x=>x.fromChainId==='137'&&same(x.fromTokenAddress,intermediate)&&Number(x.createdTimeMs)>=Number(a.createdTimeMs))
 if(second.length!==1)return
 const b=second[0]
 if(a.status!=='COMPLETED'||b.status!=='COMPLETED'||!hash(a.txHash)||!hash(b.txHash)||same(a.txHash,b.txHash)||
   typeof b.fromAmountBaseUnit!=='string'||!/^[1-9]\d{0,17}$/.test(b.fromAmountBaseUnit))return
 return {bridgeId:a.txHash,units:b.fromAmountBaseUnit,time:Number(b.createdTimeMs)}
}

export function verifiedWrap(receipt:TransactionReceipt,tx:Hex,r:FundingRoute,units:string){
 if(r.reverse||verifyMovement(receipt,tx,r,'credit')!==units)return false
 const logs=parseEventLogs({abi:erc20Abi,eventName:'Transfer',strict:true,logs:receipt.logs.filter(l=>!l.removed)})
 const debit=logs.filter(l=>same(l.address,intermediate)&&same(l.args.from,r.target))
 return debit.length===1&&same(debit[0].args.to,cash.token)&&String(debit[0].args.value)===units&&
   logs.some(l=>same(l.address,cash.token)&&same(l.args.from,zeroAddress)&&same(l.args.to,r.market)&&String(l.args.value)===units)
}

export async function wrapTransaction(r:FundingRoute,time:number,units:string){
 const url=process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL
 if(!url?.startsWith('https://')||r.reverse)return
 const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:5500})})
 if(await rpc.getChainId()!==137)return
 const head=await rpc.getBlock({blockTag:'finalized'})
 if(head.number===null||Number(head.timestamp)*1000<time)return
 // Find the historical window on late reopen without scanning every intervening block.
 let end=head.number,low=0n
 if(Number(head.timestamp)*1000>time+600000){
   while(end-low>300n){
     const mid=(end+low)/2n
     const b=await rpc.getBlock({blockNumber:mid})
     if(Number(b.timestamp)*1000<time+180000)low=mid
     else end=mid
   }
 }
 const logs=await rpc.getLogs({address:getAddress(intermediate),event:parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)'),
   args:{from:r.target,to:getAddress(cash.token)},fromBlock:end>800n?end-800n:0n,toBlock:end,strict:true})
 const hits=logs.filter(l=>!l.removed&&String(l.args.value)===units)
 if(hits.length===1&&hash(hits[0].transactionHash))return hits[0].transactionHash
}
