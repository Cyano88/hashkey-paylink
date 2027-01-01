import {directSendNotice} from './direct-send-notice.js'
import {toFunctionSelector} from 'viem'
import {Connection,PublicKey} from '@solana/web3.js'
import type {CircleLinkRecord} from '../privy-circle-link.js'
import type {WalletEvent} from './wallet-event-inbox.js'
import {readRecoveryEvmRpc} from '../evm-read.js'
import {solanaReadFetch} from '../solana-read.js'
import {providerUsageFetch,withProviderFeature} from './provider-usage.js'
import {evmActivity,solanaActivityRows} from './wallet-chain-activity.js'
export class NotifiedBeforeCompletion extends Error {}
type DirectNotice=NonNullable<ReturnType<typeof directSendNotice>>
export async function verifyWalletEvent(event:WalletEvent,link:CircleLinkRecord,d={read:readRecoveryEvmRpc,fetch:fetch},notify?:(notice:DirectNotice)=>Promise<boolean>){
 if(event.walletId!==link.circleWalletId||event.blockchain!==link.circleBlockchain)throw Error('Wallet event ownership mismatch.')
 const signal=AbortSignal.timeout(10000)
 // A signed callback can notify once, but it can never finalize the durable job.
 // Subsequent attempts always check Circle, even if the COMPLETE webhook was lost.
 const signed=event.attempts===0&&event.state==='CONFIRMED'&&link.chain==='base'&&!event.inbound&&!event.notified&&notify?event.signedSend:undefined
 const lookup=async()=>{
  const response=await providerUsageFetch({feature:'wallet-activity',network:link.chain,operation:'transaction-read'},d.fetch)('https://api.circle.com/v1/w3s/transactions/'+event.transactionId,{headers:{Authorization:'Bearer '+process.env.CIRCLE_API_KEY},signal,redirect:'error'})
  if(!response.ok)throw Error('Wallet event lookup unavailable.')
  const tx=(await response.json()).data?.transaction
  if(!tx||tx.id!==event.transactionId||tx.walletId!==link.circleWalletId||tx.blockchain!==link.circleBlockchain)throw Error('Wallet event not complete.')
  return tx
 }
 const tx=signed?{state:'CONFIRMED',txHash:signed.hash,refId:signed.reference}:await lookup()
 const direct=notify&&!event.notified&&!event.inbound&&link.chain==='base'&&(signed||tx.operation==='CONTRACT_EXECUTION')&&
  typeof tx.refId==='string'&&/^ps1-[a-f0-9]{32}$/.test(tx.refId)
 const early=direct&&event.state==='CONFIRMED'&&tx.state==='CONFIRMED'
 if(tx.state!=='COMPLETE'&&!early)throw Error('Wallet event not complete.')
 const hash=tx.txHash
 if(link.chain==='solana'){
  if(typeof hash!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(hash))throw Error('Invalid event signature.')
  const connection=new Connection(process.env.SOLANA_RPC_URL?.trim()||'https://api.mainnet-beta.solana.com',{commitment:'finalized',disableRetryOnRateLimit:true,fetch:(url,init)=>withProviderFeature('wallet-activity',()=>solanaReadFetch(url,{...init,signal}))})
  if(await connection.getGenesisHash()!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('Wrong Solana event network.')
  const parsed=await connection.getParsedTransaction(hash,{commitment:'finalized',maxSupportedTransactionVersion:0})
  if(!parsed||!parsed.meta||parsed.meta.err||!parsed.blockTime||parsed.transaction.signatures[0]!==hash)throw Error('Wallet event proof unavailable.')
  return solanaActivityRows(new PublicKey(link.circleWalletAddress),[{signature:hash,blockTime:parsed.blockTime}],[parsed])
 }
 if(typeof hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(hash))throw Error('Invalid event hash.')
 const rpc=(method:string,params:any[])=>withProviderFeature('wallet-activity',()=>d.read(link.chain as Exclude<CircleLinkRecord['chain'],'solana'>,method,params,signal))
 // An early sender notification cannot return rows to the settlement or activity feeds.
 // L1 finalization can lag Base activity by minutes. Recovery/settlement retain
 // their own stronger finality policies; this path never authorizes fulfillment.
 const receipt=await rpc('eth_getTransactionReceipt',[hash]) as any,head=await rpc('eth_getBlockByNumber',['latest',false]) as any
 if(!receipt||receipt.transactionHash?.toLowerCase()!==hash.toLowerCase()||receipt.status!=='0x1'||!receipt.blockNumber||!head?.number||BigInt(head.number)<BigInt(receipt.blockNumber))throw Error('Wallet event confirmation pending.')
 const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]) as any
 if(!block?.hash||block.hash.toLowerCase()!==receipt.blockHash?.toLowerCase())throw Error('Wallet event block changed.')
 if(link.chain==='base'&&event.inbound&&Array.isArray(receipt.logs)){
  const {incomingStocks,queueStockReceipt,stockCredit,recordStockCredit,stockCreditUnits}=await import('./base-stock-received.js')
  for(const asset of incomingStocks(link.circleWalletAddress,hash,block.hash,receipt.logs)){
   const raw=await rpc('eth_call',[{to:asset,data:toFunctionSelector('uiMultiplier()')},receipt.blockNumber]).catch(()=>null)
   const ratio=typeof raw==='string'&&/^0x[0-9a-f]{64}$/i.test(raw)?BigInt(raw):0n
   for(const [from,units] of stockCreditUnits(link.circleWalletAddress,asset,hash,block.hash,receipt.logs)){
    await recordStockCredit(stockCredit(link.circleWalletAddress,asset,hash,Number(block.timestamp)*1000,from,units,ratio))
   }
   await queueStockReceipt(link.circleWalletAddress,asset,hash,event.receivedAt)
  }
 }
 const rows=await evmActivity(link.chain,link.circleWalletAddress,signal,d.read,{from:BigInt(receipt.blockNumber),to:BigInt(receipt.blockNumber)})
 const matched=rows.filter(row=>row.txHash?.toLowerCase()===hash.toLowerCase())
 if(direct&&notify){
  const notice=directSendNotice(matched,event.walletId,link.circleWalletAddress,tx.refId,Date.now())
  if(early&&!notice)throw Error('Direct send proof mismatch.')
  if(notice){
   const sent=await notify(notice).catch(()=>false)
   if(early&&sent)throw new NotifiedBeforeCompletion()
   if(early)throw Error('Sender push deferred.')
  }
 }
 if(early)throw Error('Wallet event not complete.')
 return matched
}
