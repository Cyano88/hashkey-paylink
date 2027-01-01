import {isAddress,parseUnits,zeroAddress,keccak256,toHex,padHex} from 'viem'
const escrow='0x30f6a8457f8e42371e204a9c103f2bd42341dd0f'
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const transfer=keccak256(toHex('Transfer(address,address,uint256)'))
const refunded=keccak256(toHex('OrderRefunded(uint256,bytes32)'))
const word=v=>typeof v==='string'&&/^0x[0-9a-f]{64}$/i.test(v)
const same=(a,b)=>typeof a==='string'&&a.toLowerCase()===b
const pending={state:'verify-refund'}

// Only call with a server-owned order, its original quote, and the authenticated
// Paycrest order detail. The webhook's txHash is not proof of a refund.
export async function verifyBankReturn(order,detail,client){
 try{
  const address=order.refund_address?.toLowerCase()
  if(!isAddress(address)||address===zeroAddress||!order.paycrest_order_id||detail.id!==order.paycrest_order_id||
     !['expired','refunded'].includes(detail.status)||order.source_network!=='base'||order.source_token!=='USDC'||
     !same(detail.refundAddress||detail.returnAddress,address)||!Array.isArray(detail.transactionLogs))return pending
  const refunds=detail.transactionLogs.filter(x=>x.status==='order_refunded')
  if(refunds.length!==1||!word(refunds[0].tx_hash))return pending
  const tx=refunds[0].tx_hash.toLowerCase()
  const amount=detail.amountReturned
  if(typeof amount!=='string'||!/^\d{1,10}(\.\d{1,6})?$/.test(amount))return pending
  const units=parseUnits(amount,6)
  if(units<=0n||units>parseUnits(order.amount_usdc,6)||await client.getChainId()!==8453)return pending
  const r=await client.getTransactionReceipt({hash:tx})
  if(r.status!=='success'||!same(r.transactionHash,tx)||!word(r.blockHash)||typeof r.blockNumber!=='bigint')return pending
  const tip=await client.getBlock({blockTag:'finalized'})
  if(typeof tip.number!=='bigint'||tip.number<r.blockNumber||(await client.getBlock({blockNumber:r.blockNumber})).hash!==r.blockHash)return pending
  const valid=l=>!l.removed&&l.blockHash===r.blockHash&&l.transactionHash===r.transactionHash
  const logs=r.logs.filter(l=>valid(l)&&same(l.address,usdc)&&l.topics.length===3&&same(l.topics[0],transfer)&&
    same(l.topics[2],padHex(address))&&word(l.data)&&BigInt(l.data)===units)
  if(logs.length!==1)return pending
  if(detail.status==='refunded'){
   const id=detail.gatewayId?.toLowerCase()
   if(!word(id)||!same(refunds[0].gateway_id,id)||!same(logs[0].topics[1],padHex(escrow))||
     r.logs.filter(l=>valid(l)&&same(l.address,escrow)&&same(l.topics[0],refunded)&&same(l.topics[1],id)).length!==1)return pending
  }else if(!same(logs[0].topics[1],padHex(order.receive_address.toLowerCase())))return pending
  return {state:'refunded',transaction:tx,amountReturned:amount}
 }catch{return pending}
}
