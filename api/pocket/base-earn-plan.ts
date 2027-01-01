import {fastBatch,type FastPlan,type fastQuote} from './gateway-fast-base.js'
import {decodeFunctionData,encodeFunctionData,parseAbi,parseEventLogs,type Address,type TransactionReceipt} from 'viem'
import {depositBatch} from './gateway-deposit.js'
import {evmGasRecipient} from '../../src/lib/platformFees.js'
import {nativeFeeToUsdcUnits} from '../payment-network-fees.js'

export const vaults={
  "gauntlet": "0xee8f4ec5672f09119b96ab6fb59c27e1b7e44b61",
  "steakhouse": "0xbeefe94c8ad530842bfe7d8b397938ffc1cb83b2",
  "spark": "0x7bfa7c4f149e7415b73bdedfe609237e29cbf34a"
} as const
export type Vault=keyof typeof vaults
export const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
export const abi=parseAbi([
 'function asset() view returns (address)',
 'function balanceOf(address owner) view returns (uint256)',
 'function previewDeposit(uint256 assets) view returns (uint256)',
 'function previewWithdraw(uint256 assets) view returns (uint256)',
 'function previewRedeem(uint256 shares) view returns (uint256)',
 'function deposit(uint256 assets,address receiver) returns (uint256)',
 'function withdraw(uint256 assets,address receiver,address owner) returns (uint256)',
 'function approve(address spender,uint256 amount) returns (bool)',
 'function transfer(address to,uint256 amount) returns (bool)',
 'event Deposit(address indexed sender,address indexed owner,uint256 assets,uint256 shares)',
 'event Withdraw(address indexed sender,address indexed receiver,address indexed owner,uint256 assets,uint256 shares)',
 'event Transfer(address indexed from,address indexed to,uint256 value)'
])
const batch=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
export function check(x:unknown):asserts x{if(!x)throw Error('Invalid Earn operation')}
export type Plan={fast?:FastPlan;vault:Vault;wallet:Address;gross:bigint;withdraw:boolean}
export function earnBatch(p:Plan,fee:bigint){
 const {wallet,gross,withdraw}=p,vault=vaults[p.vault],net=gross-fee
 check(Object.hasOwn(vaults,p.vault)&&fee>0n&&net>0n&&gross<=BigInt(Number.MAX_SAFE_INTEGER))
 const call=(target:Address,data:Address)=>({target,value:0n,data})
 const approve=(amount:bigint)=>call(usdc,encodeFunctionData({abi,functionName:'approve',args:[vault,amount]}))
 const calls=withdraw?[
  call(vault,encodeFunctionData({abi,functionName:'withdraw',args:[gross,wallet,wallet]})),
  ...decodeFunctionData({abi:batch,data:p.fast?fastBatch(p.fast,wallet,net,fee):depositBatch(net,fee,'base')}).args[0]
 ]:[
  approve(0n),approve(net),
  call(vault,encodeFunctionData({abi,functionName:'deposit',args:[net,wallet]})),
  approve(0n),
  call(usdc,encodeFunctionData({abi,functionName:'transfer',args:[evmGasRecipient({feeRoutingVersion:2}) as Address,fee]}))
 ]
 return encodeFunctionData({abi:batch,functionName:'executeBatch',args:[calls]})
}
export class EarnAmountTooSmall extends Error {}
export async function simulateEarn(p:Plan,rate:bigint,estimate:(data:Address)=>Promise<string>){
 let fee=1n
 for(let i=0;i<4;i++){
  if(p.gross<=fee)throw new EarnAmountTooSmall()
  const data=earnBatch(p,fee)
  const next=nativeFeeToUsdcUnits(await estimate(data),rate)
  if(next===fee)return {fee,net:p.gross-fee,data}
  fee=next
 }
 throw Error('Unstable fee')
}
export function settledShares(p:Plan,r:TransactionReceipt){
 const events=parseEventLogs({abi,logs:r.logs.filter(l=>l.address.toLowerCase()===vaults[p.vault])})
 const changes=events.filter(e=>e.eventName!=='Transfer')
 check(changes.length===1)
 return changes[0].args.shares
}
export function verifyEarn(p:Plan,fee:bigint,r:TransactionReceipt){
 const vault=vaults[p.vault],wallet=p.wallet.toLowerCase(),net=p.gross-fee
 if(r.status!=='success'||net<=0n||r.logs.some(l=>l.removed||l.transactionHash!==r.transactionHash||l.blockHash!==r.blockHash))return false
 const events=parseEventLogs({abi,logs:r.logs.filter(l=>l.address.toLowerCase()===vault)})
 const changes=events.filter(e=>e.eventName!=='Transfer')
 const e=changes[0]
 if(changes.length!==1||e.args.owner.toLowerCase()!==wallet||e.args.sender.toLowerCase()!==wallet||e.args.shares<=0n)return false
 if(p.withdraw?e.eventName!=='Withdraw'||e.args.receiver.toLowerCase()!==wallet||e.args.assets!==p.gross:
   e.eventName!=='Deposit'||e.args.assets!==net)return false
 const transfers=parseEventLogs({abi,eventName:'Transfer',logs:r.logs.filter(l=>l.address.toLowerCase()===usdc)})
 const debits=transfers.filter(t=>t.args.from.toLowerCase()===wallet)
 if(p.withdraw&&p.fast){
  const gas=fee-BigInt(p.fast.providerFee)
  return gas>0n&&debits.reduce((n,t)=>n+t.args.value,0n)===p.gross&&debits.some(t=>t.args.value===gas&&t.args.to.toLowerCase()===evmGasRecipient({feeRoutingVersion:2}).toLowerCase())
 }
 return debits.length===2&&debits.some(t=>t.args.value===fee&&t.args.to.toLowerCase()===evmGasRecipient({feeRoutingVersion:2}).toLowerCase())&&
   debits.some(t=>t.args.value===net&&t.args.to.toLowerCase()===(p.withdraw?'0x77777777dcc4d5a8b6e418fd04d8997ef11000ee':vault))
}
export async function simulateFastEarn(p:Plan,rate:bigint,estimate:(data:Address)=>Promise<string>,arc:Address,arcId:string,quote:typeof fastQuote){
 check(p.withdraw)
 let fee=1n
 for(let pass=0;pass<5;pass++){
  if(p.gross<=fee)throw new EarnAmountTooSmall()
  const net=p.gross-fee
  const fast=await quote(p.wallet,arc,arcId,String(net))
  const provider=BigInt(fast.providerFee)
  if(provider>=fee){fee=provider+1n;continue}
  const data=earnBatch({...p,fast},fee)
  const next=provider+nativeFeeToUsdcUnits(await estimate(data),rate)
  if(next===fee&&fast.expiry>Date.now()+45000)return {fee,net,data,fast}
  fee=next
 }
 throw Error('Unstable fee')
}
