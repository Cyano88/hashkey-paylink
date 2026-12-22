import {baseStockGiftAmounts} from '../../../src/pocket/lib/baseStockGiftAmounts.js'
﻿import {decodeEventLog,parseAbi,type Address,type Hex} from 'viem'
import {baseGiftId,type planBaseStockGift} from './base-stock-funding.js'
const abi=parseAbi([
 'event Funded(bytes32 indexed id,address indexed sender,address indexed recipient,address asset,uint256 units,uint256 fee,uint64 unlockAt)',
 'event Transfer(address indexed from,address indexed to,uint256 value)'
])
type Log={address:string;topics:readonly string[];data:string;transactionHash:string;removed?:boolean}
type Receipt={status:number|null;hash:string;blockHash:string;blockNumber:number;logs:readonly Log[]}
type Proof={chainId:number;finalizedHead:number;canonicalBlockHash:string;transactionHash:string}
type Plan=ReturnType<typeof planBaseStockGift>
type Intent=Parameters<typeof planBaseStockGift>[0]
type Deployment=Parameters<typeof planBaseStockGift>[1]
const eq=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
export function verifiedBaseFunding(g:Intent,d:Deployment,plan:Plan,r:Receipt,p:Proof){
 const amounts=baseStockGiftAmounts(g.units)
 if(g.units===0n||plan.id!==baseGiftId(g.sender,g.salt)||plan.total!==amounts.total||plan.fee!==amounts.fee)
  throw Error('Funding review mismatch')
 if(p.chainId!==8453||r.status!==1||!Number.isSafeInteger(r.blockNumber)||r.blockNumber<=0||
  !Number.isSafeInteger(p.finalizedHead)||r.blockNumber>p.finalizedHead||
  !/^0x[0-9a-f]{64}$/i.test(r.hash)||!/^0x[0-9a-f]{64}$/i.test(r.blockHash)||
  !eq(p.transactionHash,r.hash)||!eq(p.canonicalBlockHash,r.blockHash))throw Error('Funding not final')
 let funded=0,locked=0,paid=0
 for(const log of r.logs){
  if(log.removed||!eq(log.transactionHash,r.hash)||!log.topics.length)continue
  if(!eq(log.address,d.escrow)&&!eq(log.address,g.asset))continue
  let event
  try{event=decodeEventLog({abi,data:log.data as Hex,topics:[...log.topics] as [Hex,...Hex[]]})}catch{continue}
  if(event.eventName==='Funded'&&eq(log.address,d.escrow)){
   const a=event.args
   if(a.id===plan.id&&eq(a.sender,g.sender)&&eq(a.recipient,g.recipient)&&eq(a.asset,g.asset)&&
     a.units===g.units&&a.fee===plan.fee&&a.unlockAt===BigInt(g.unlockAt))funded++
  }
  if(event.eventName==='Transfer'&&eq(log.address,g.asset)){
   const {from,to,value}=event.args
   if(!eq(from,g.sender))continue
   if(eq(to,d.escrow)&&value===g.units)locked++
   else if(eq(to,d.treasury)&&value===plan.fee)paid++
   else throw Error('Unexpected stock debit')
  }
 }
 if(funded!==1||locked!==1||paid!==(plan.fee?1:0))throw Error('Incomplete stock gift funding')
 return {id:plan.id,unlockAt:g.unlockAt,escrow:d.escrow as Address,transactionHash:r.hash,blockNumber:r.blockNumber}
}
