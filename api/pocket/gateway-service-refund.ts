import {encodeFunctionData,isAddress,parseAbi,parseUnits,zeroAddress,createPublicClient,http,type Hex} from 'viem'
import {token,gateway} from './gateway-fast-base.js'
import {verifyServiceRefund} from './gateway-deposit-proof.js'
import type {createCircleDeveloperTreasuryClient} from '../circle-developer-treasury.js'
import type {Service} from './gateway-services.js'

const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)',
 'function approve(address,uint256)','function depositFor(address,address,uint256)'])
export function refundBatch(depositor:string,amount:string){
 if(!isAddress(depositor)||depositor===zeroAddress||!/^\d{1,12}(?:\.\d{1,6})?$/.test(amount))throw Error('Invalid refund')
 const units=parseUnits(amount,6)
 if(units<=0n)throw Error('Invalid refund')
 const approve=(n:bigint)=>({target:token,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[gateway,n]})} as const)
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[approve(0n),approve(units),
  {target:gateway,value:0n,data:encodeFunctionData({abi,functionName:'depositFor',args:[token,depositor,units]})},approve(0n)]]})
}
type Client=ReturnType<typeof createCircleDeveloperTreasuryClient>
export async function serviceRefund(service:Service,circle:Client,save?:(id:string)=>Promise<void>){
 const {item}=service
 const [payer,treasury,amount,key,existing]=service.kind==='bill'
   ?[service.item.payerWallet,service.item.treasuryAddress,service.item.amountUsdc,service.item.refundIdempotencyKey,service.item.refundCircleTransactionId]
   :[service.item.payer,service.item.treasury,service.item.price.total,service.item.refundKey,service.item.refundTransactionId]
 if(!item.serviceCash||!key||!item.txHash||!['refunding','refund_submitted'].includes(item.state))throw Error('Refund unavailable')
 const {serviceEvidence}=await import('./gateway-service-payment.js')
 if((await serviceEvidence(service,undefined,true))?.tx!==item.txHash)throw Error('Payment mismatch')
 const wallet=await circle.verifyConfiguredWallet()
 if(wallet.address.toLowerCase()!==treasury.toLowerCase()||wallet.accountType!=='SCA'||wallet.blockchain!=='BASE')throw Error('Refund treasury mismatch')
 const refId='cash-refund:'+service.kind+':'+item.id
 const transactionId=existing||(await circle.createServiceRefund({idempotencyKey:key,refId,depositor:payer,amount})).id
 if(!existing&&save)await save(transactionId)
 const tx=await circle.getTransaction(transactionId)
 if(tx.id!==transactionId||tx.walletId!==wallet.id||tx.refId!==refId||tx.blockchain!=='BASE')throw Error('Refund mismatch')
 const txHash=tx.txHash?.toLowerCase()||''
 const rpc=process.env.PRIVATE_RPC_URL
 const confirmed=!!(rpc?.startsWith('https://')&&txHash&&await verifyServiceRefund(payer.toLowerCase(),treasury.toLowerCase(),
   String(parseUnits(amount,6)),txHash as Hex,createPublicClient({transport:http(rpc,{retryCount:0,timeout:5000})})))
 return {transactionId,txHash,confirmed,state:tx.state}
}
