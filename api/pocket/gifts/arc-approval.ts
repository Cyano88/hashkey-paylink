import {createHash} from 'node:crypto'
import {encodeFunctionData,parseAbi,type Address,type Hex} from 'viem'
import {GiftError} from './types.js'
import type {prepareClaim} from './arc-recipient-flow.js'
type Issue=typeof import('../../circle-solana-email.js').createCircleGasStationEvmChallenge
const calls=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const abi=parseAbi(['function claim(bytes32 id,bytes32 accountId,address recipient,uint64 deadline,bytes giftSig,bytes userSig)'])
export function claimCall(claim:Awaited<ReturnType<typeof prepareClaim>>,giftSig:Hex,userSig:Hex){
 const m=claim.message
 return encodeFunctionData({abi,functionName:'claim',args:[m.giftId,m.accountId,m.recipient,BigInt(m.deadline),giftSig,userSig]})
}
export async function arcApproval(wallet:{walletId:string;address:Address},body:Record<string,string>,
  escrow:Address,kind:'claim'|'refund',data:Hex,issue?:Issue){
 if(!body.userToken?.trim()||body.userToken.length>8000||!/^0x[0-9a-f]{40}$/i.test(body.wallet)||
    body.wallet.toLowerCase()!==wallet.address.toLowerCase()||!/^[a-f0-9]{32}$/.test(body.attempt))
   throw new GiftError(409,'Check your Pocket wallet and try again.')
 const callData=encodeFunctionData({abi:calls,functionName:'executeBatch',args:[[{target:escrow,value:0n,data}]]})
 const key=createHash('sha256').update(JSON.stringify(['cash-gift',wallet.walletId,body.id,kind,body.attempt,callData])).digest('hex')
 const idempotencyKey=[key.slice(0,8),key.slice(8,12),'4'+key.slice(13,16),'8'+key.slice(17,20),key.slice(20,32)].join('-')
 const create=issue??(await import('../../circle-solana-email.js')).createCircleGasStationEvmChallenge
 const {challengeId}=await create({chain:'arc',userToken:body.userToken,walletId:wallet.walletId,walletAddress:wallet.address,
    refId:'cash-gift:'+kind+':'+body.id.slice(2),idempotencyKey,callData})
 if(!challengeId)throw new GiftError(503,'Approval unavailable. Try again.')
 return {approval:{challengeId,wallet:wallet.address,kind,id:body.id}}
}
