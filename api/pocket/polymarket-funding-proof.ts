import {marketBlockTag} from './polymarket-finality.js'
import {createPublicClient, http, parseEventLogs, erc20Abi, type Address, type Hex, type TransactionReceipt} from 'viem'
import {base,cash} from './polymarket-cash.js'

export type FundingRoute={reverse?:boolean;wallet:Address;target:Address;market:Address;amount:string}
const hash=(x:unknown):x is Hex=>typeof x==='string'&&/^0x[0-9a-f]{64}$/i.test(x)
const same=(a:unknown,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase()

export function verifyMovement(receipt:TransactionReceipt,tx:Hex,route:FundingRoute,leg:'source'|'credit'){
  if(receipt.status!=='success'||!hash(tx)||!same(receipt.transactionHash,tx))return
  const source=leg==='source',token=source!==!!route.reverse?base.token:cash.token
  const account=source?route.wallet:route.market
  const logs=parseEventLogs({abi:erc20Abi,eventName:'Transfer',strict:true,
    logs:receipt.logs.filter(l=>same(l.address,token)&&!l.removed)})
    .filter(l=>same(l.args.from,account)||same(l.args.to,account))
  if(logs.length!==1)return
  const {from,to,value}=logs[0].args
  if(value<=0n||same(from,to))return
  if(source?(!same(from,account)||!same(to,route.target)||String(value)!==route.amount):!same(to,account))return
  return String(value)
}

export async function confirmedReceipt(leg:'source'|'credit',tx:Hex,inclusionOnly=false){
  const source=leg==='source'
  const url=source?process.env.PRIVATE_RPC_URL:process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL
  if(!url?.startsWith('https://')||!hash(tx))throw Error('Funding verification unavailable')
  const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:4500})})
  const expected=source?8453:137
  const [chain,receipt,head]=await Promise.all([
    rpc.getChainId(),rpc.getTransactionReceipt({hash:tx}),rpc.getBlock({blockTag:source&&inclusionOnly?'latest':marketBlockTag(expected)})
  ])
  if(chain!==expected)throw Error('Unexpected network')
  if(head.number===null||typeof receipt.blockNumber!=='bigint'||head.number<receipt.blockNumber||!hash(receipt.blockHash))return
  const block=await rpc.getBlock({blockNumber:receipt.blockNumber})
  if(!same(block.hash,receipt.blockHash))return
  return {receipt,time:Number(block.timestamp)*1000}
}

export async function bridgePage(target:Address){
  const response=await fetch('https://bridge.polymarket.com/status/'+target+'?limit=100',{
    cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6000)})
  if(!response.ok)throw Error('Bridge status unavailable')
  return response.json()
}

// Bridge txHash is the destination hash. Status by itself cannot prove source attribution.
export function creditCandidate(page:unknown,route:FundingRoute,sourceTime:number){
  const data=page as {transactions?:Record<string,unknown>[],nextCursor?:unknown}
  if(!Array.isArray(data?.transactions)||!Number.isSafeInteger(sourceTime))return
  const [src,dst]=route.reverse?[cash,base]:[base,cash]
  const rows=data.transactions.filter(r=>String(r?.fromChainId)===src.chainId&&same(r.fromTokenAddress,src.token)&&
    r.fromAmountBaseUnit===route.amount&&String(r.toChainId)===dst.chainId&&same(r.toTokenAddress,dst.token))
  if(rows.some(r=>!Number.isSafeInteger(r.createdTimeMs)))return
  if(data.nextCursor&&!data.transactions.some(r=>Number(r.createdTimeMs)<sourceTime))return
  const recent=rows.filter(r=>Number(r.createdTimeMs)>=sourceTime)
  if(recent.length!==1||recent[0].status!=='COMPLETED'||!hash(recent[0].txHash))return
  return recent[0].txHash
}
