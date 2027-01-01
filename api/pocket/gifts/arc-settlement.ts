import {decodeEventLog,getAddress,parseAbi,type Address,type Hex,type PublicClient} from 'viem'
import type {ArcRecord} from './arc-routes.js'
import {arcGiftFee} from '../../../src/pocket/lib/arcGiftSpec.js'
import {arcBurnIntent} from './arc-gateway.js'

export const arcEvents=parseAbi([
 'event Funded(bytes32 indexed id, bytes32 indexed transferId, address indexed sender, uint256 principal, uint256 fee)',
 'event Claimed(bytes32 indexed id,address indexed recipient,uint256 amount)',
 'event Refunded(bytes32 indexed id,address indexed sender,uint256 amount)',
 'event ReturnedToWallet(bytes32 indexed transferId,address indexed sender,uint256 amount)'
])
// Called on a transaction hint by a trusted backend only. Ignore the hint's payload.
export async function verifiedArcEvents(client:Pick<PublicClient,'getChainId'|'getTransactionReceipt'|'getBlock'>,handler:Address,row:ArcRecord,hash:Hex){
 if(await client.getChainId()!==5042)throw Error('Wrong Arc network')
 const receipt=await client.getTransactionReceipt({hash})
 if(receipt.status!=='success'||receipt.transactionHash!==hash)return []
 const head=await client.getBlock({blockTag:'finalized'})
 if(head.number==null||head.number<receipt.blockNumber)return []
 const block=await client.getBlock({blockNumber:receipt.blockNumber})
 if(!block.hash||block.hash!==receipt.blockHash)return []
 const {id,sender,plan}=row.bound
 const principal=plan.amount*BigInt(plan.count)
 const {spec}=arcBurnIntent(row,handler)
 const events=[]
 for(const log of receipt.logs){
  if(log.removed||log.logIndex==null||log.transactionHash!==hash||log.blockHash!==receipt.blockHash)continue
  const source=getAddress(log.address)
  if(source!==getAddress(handler)&&source!==getAddress(row.escrow))continue
  let event
  try{event=decodeEventLog({abi:arcEvents,topics:log.topics,data:log.data,strict:true})}catch{continue}
  const base={giftId:id,hash,index:log.logIndex}
  if(event.eventName==='ReturnedToWallet'){
   const a=event.args
   if(source===getAddress(handler)&&a.sender===sender.address&&a.transferId===row.gateway.hash&&a.amount===BigInt(spec.value))
    events.push({...base,kind:'returned' as const,units:a.amount,recipient:a.sender})
   continue
  }
  if(source!==getAddress(row.escrow)||event.args.id!==id)continue
  if(event.eventName==='Funded'){
   const a=event.args
   if(a.sender===sender.address&&a.transferId===row.gateway.hash&&a.principal===principal&&a.fee===arcGiftFee(principal))
    events.push({...base,kind:'funded' as const,units:principal,recipient:plan.recipient})
  }else if(event.eventName==='Claimed'){
   const a=event.args
   if(a.amount===plan.amount&&(!row.bound.target||row.bound.target.address===a.recipient))
    events.push({...base,kind:'claimed' as const,units:a.amount,recipient:a.recipient})
  }else if(event.args.sender===sender.address&&event.args.amount>0n&&event.args.amount<=principal){
   events.push({...base,kind:'refunded' as const,units:event.args.amount,recipient:sender.address})
  }
 }
 return events
}
export type VerifiedEvent=Awaited<ReturnType<typeof verifiedArcEvents>>[number]
