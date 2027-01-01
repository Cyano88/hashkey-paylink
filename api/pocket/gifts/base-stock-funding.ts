import {baseStockGiftAmounts,maxBaseStockGift} from '../../../src/pocket/lib/baseStockGiftAmounts.js'
﻿import {encodeAbiParameters,encodeFunctionData,keccak256,parseAbi,isAddress,zeroAddress,zeroHash,type Address,type Hex} from 'viem'
import {isBaseShare} from '../../../src/pocket/lib/pocketBaseShares.js'

const abi=parseAbi([
  'function approve(address spender,uint256 amount) returns(bool)',
  'function fund(bytes32 salt,address asset,address recipient,uint256 units,uint64 unlockAt,uint256 ratio,uint64 deadline)',
  'function executeBatch((address target,uint256 value,bytes data)[] calls)'
])
type Intent={
  recipientId?:string; beneficiary?:string; message?:string; instant?:boolean
  sender:Address; recipient:Address; asset:Address; units:bigint; unlockAt:number; salt:Hex
  deadline:number; multiplier:bigint; walletId:string; ownerId:string; attemptId:string
}
type Deployment={escrow:Address;treasury:Address;codeHash:Hex}
type State={
  chainId:number;escrow:Address;codeHash:Hex;treasury:Address;blockTime:number
  supported:boolean;paused:boolean;eligible:boolean;exists:boolean;allowance:bigint
  balance:bigint;multiplier:bigint;fee:bigint;recipient:Address
}
type Link={chain:string;purpose?:string;privyUserId:string;circleBlockchain:string;circleWalletId:string;circleWalletAddress:string}
type Challenge={chain:'base';walletId:string;walletAddress:string;userToken:string;refId:string;idempotencyKey:string;callData:Hex}
type Issue=(input:Challenge)=>Promise<{challengeId?:string;transactionId?:string}>
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
const word=(v:string)=>/^0x[0-9a-f]{64}$/i.test(v)&&!same(v,zeroHash)
function anniversary(seconds:number){
  const d=new Date(seconds*1000),month=d.getUTCMonth()
  d.setUTCFullYear(d.getUTCFullYear()+1)
  if(d.getUTCMonth()!==month)d.setUTCDate(0)
  return d.getTime()/1000
}

export function baseGiftId(sender:Address,salt:Hex){
 return keccak256(encodeAbiParameters([{type:'address'},{type:'bytes32'}],[sender,salt]))
}

// Only pass server-owned records and fresh chain reads, never a request body or client calldata.
export function planBaseStockGift(g:Intent,d:Deployment,s:State){
  const addresses=[g.sender,g.recipient,g.asset,d.escrow,d.treasury]
  if(addresses.some(a=>!isAddress(a)||same(a,zeroAddress)||BigInt(a)===0xdeadn)||
    new Set(addresses.map(a=>a.toLowerCase())).size!==addresses.length||
    !word(g.salt)||!word(d.codeHash)||!isBaseShare(g.asset)||isBaseShare(g.recipient)||
    !same(s.escrow,d.escrow)||!same(s.codeHash,d.codeHash)||!same(s.treasury,d.treasury)||
    !same(s.recipient,g.recipient)||s.supported!==true||s.paused!==false||s.exists!==false||s.eligible!==true)
    throw Error('Stock gift unavailable')
  if(!Number.isSafeInteger(g.deadline)||g.deadline<=s.blockTime||!Number.isSafeInteger(s.blockTime)||s.blockTime<946684800||s.blockTime>=4102444800||
    !Number.isSafeInteger(g.unlockAt)||(g.instant===true?g.unlockAt!==0:g.unlockAt<=s.blockTime)||g.unlockAt>anniversary(s.blockTime))
    throw Error('Invalid unlock time')
  const {fee,total}=baseStockGiftAmounts(g.units)
  if(g.units<=0n||s.fee!==fee||s.multiplier!==g.multiplier||g.multiplier<=0n||
    typeof s.balance!=='bigint'||g.units>maxBaseStockGift(s.balance)||typeof s.allowance!=='bigint'||s.allowance<0n)
    throw Error('Stock gift review changed')
  const id=baseGiftId(g.sender,g.salt)
  const approve=(amount:bigint)=>({target:g.asset,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[d.escrow,amount]})})
  const fund={target:d.escrow,value:0n,data:encodeFunctionData({abi,functionName:'fund',args:[g.salt,g.asset,g.recipient,g.units,BigInt(g.unlockAt),g.multiplier,BigInt(g.deadline)]})}
  const calls=[...(s.allowance>0n?[approve(0n)]:[]),approve(total),fund]
  return {id,fee,total,callData:encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})}
}

export async function approveBaseStockGift(g:Intent,d:Deployment,s:State,link:Link,userToken:string,
  simulate:(sender:Address,data:Hex)=>Promise<boolean>,issue:Issue){
  if(s.chainId!==8453||!g.ownerId||!g.walletId||!userToken.trim()||userToken.length>8000||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(g.attemptId)||
    link.chain!=='base'||link.circleBlockchain!=='BASE'||(link.purpose??'payment')!=='payment'||
    link.privyUserId!==g.ownerId||link.circleWalletId!==g.walletId||!same(link.circleWalletAddress,g.sender))
    throw Error('Invalid Base wallet binding')
  const plan=planBaseStockGift(g,d,s)
  if(await simulate(g.sender,plan.callData)!==true)throw Error('Stock gift simulation failed')
  const result=await issue({chain:'base',walletId:g.walletId,walletAddress:g.sender,userToken,
    refId:'stock-gift:'+g.attemptId,idempotencyKey:g.attemptId,callData:plan.callData})
  if(!result.challengeId)throw Error('Check existing stock gift attempt')
  return {giftId:plan.id,challengeId:result.challengeId,transactionId:result.transactionId}
}
