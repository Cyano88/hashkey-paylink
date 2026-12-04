import {entryPoint07Abi} from 'viem/account-abstraction'
import {parseEventLogs,type Hex} from 'viem'
import {inboundBridgeClient} from './pocket/inbound-bridge-networks.js'
import {XLAYER_ENTRY_POINT} from './pocket/xlayer-sponsored-cost.js'

const hash=(value:unknown):value is Hex=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value)
const id=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9_-]{1,128}$/i.test(value)
export type CeloDispatchRef={walletId:string;transactionId?:string;operation?:Hex;transaction?:Hex}
export function celoDispatchRef(walletId:string,data:any):CeloDispatchRef|undefined{
 if(!id(walletId)||data?.caip2!=='eip155:42220')return
 const transactionId=id(data.transaction_id)?data.transaction_id:undefined
 const operation=hash(data.user_operation_hash)?data.user_operation_hash:undefined
 const transaction=hash(data.hash)?data.hash:undefined
 if(transactionId||operation||transaction)return {walletId,transactionId,operation,transaction}
}

export async function confirmedCeloFailure(ref:CeloDispatchRef,payer:string,client=inboundBridgeClient('celo'),request=fetch){
 let {transaction,operation}=ref
 if(!transaction&&ref.transactionId){
  const app=process.env.PRIVY_APP_ID||process.env.VITE_PRIVY_APP_ID,secret=process.env.PRIVY_APP_SECRET
  if(!id(ref.transactionId)||!app||!secret)return false
  const response=await request('https://api.privy.io/v1/transactions/'+ref.transactionId,{headers:{'privy-app-id':app,Authorization:'Basic '+Buffer.from(app+':'+secret).toString('base64')},redirect:'error',signal:AbortSignal.timeout(8000)})
  if(!response.ok)return false
  const tx=await response.json()
  if(tx.id!==ref.transactionId||tx.wallet_id!==ref.walletId||tx.caip2!=='eip155:42220'||operation&&tx.user_operation_hash&&tx.user_operation_hash.toLowerCase()!==operation.toLowerCase())return false
  if(hash(tx.transaction_hash))transaction=tx.transaction_hash
  if(hash(tx.user_operation_hash))operation=tx.user_operation_hash
 }
 if(await client.getChainId()!==42220)return false
 if(!transaction&&operation){
  const result:any=await client.request({method:'eth_getUserOperationReceipt',params:[operation]} as any)
  if(result?.userOpHash?.toLowerCase()!==operation.toLowerCase()||result?.sender?.toLowerCase()!==payer.toLowerCase()||!hash(result?.receipt?.transactionHash))return false
  transaction=result.receipt.transactionHash
 }
 if(!transaction)return false
 const receipt=await client.getTransactionReceipt({hash:transaction})
 if(receipt.transactionHash.toLowerCase()!==transaction.toLowerCase()||receipt.to?.toLowerCase()!==XLAYER_ENTRY_POINT)return false
 const finalized=await client.getBlock({blockTag:'finalized'})
 if(finalized.number===null||finalized.number<receipt.blockNumber)return false
 const canonical=await client.getBlock({blockNumber:receipt.blockNumber})
 if(canonical.hash!==receipt.blockHash)return false
 // A reverted outer bundle may still be resubmitted by a bundler. Only the
 // finalized EntryPoint outcome for this exact user operation is conclusive.
 if(!operation||receipt.status!=='success')return false
 const events=parseEventLogs({abi:entryPoint07Abi,eventName:'UserOperationEvent',logs:receipt.logs.filter(log=>!log.removed&&log.address.toLowerCase()===XLAYER_ENTRY_POINT)})
 return events.some(({args})=>args.userOpHash.toLowerCase()===operation.toLowerCase()&&args.sender.toLowerCase()===payer.toLowerCase()&&args.success===false)
}
