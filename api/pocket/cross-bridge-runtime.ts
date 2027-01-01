import {formatUnits,parseAbi,type Hex} from 'viem'
import {readManualBridgeRetry,retryScope} from './cross-bridge-manual-retry.js'
import {crossBridgeReservationReleased} from './cross-bridge-release.js'
import {readDurableJson,mutateDurableJson} from '../render-durable-store.js'
import {crossBridgeJournalKey,crossBridgeReservationStore} from './cross-bridge-reservation.js'
import type {CrossBridgeJournal} from './cross-bridge-reservation-guard.js'
import {openCrossBridgeReview} from './cross-bridge-review.js'
import {createCrossBridgeCircleSettlement} from './cross-bridge-circle-settlement.js'
import {readIncludedBridgeDebit} from './circle-bridge-source-reader.js'
import {proveCrossBridgeCircleSource,readCrossBridgeCircleSourceState} from './cross-bridge-circle-source.js'
import {readCrossBridgePrivySource} from './cross-bridge-privy-source.js'
import {readCrossBridgeSolanaSource} from './cross-bridge-solana-source.js'
import {createCrossBridgeCircleRuntime} from './cross-bridge-circle-runtime.js'
import {createCrossBridgePrivyRuntime} from './cross-bridge-privy-runtime.js'
import {createCrossBridgeSolanaRuntime} from './cross-bridge-solana-runtime.js'
import {crossBridgePreflight} from './cross-bridge-quote.js'
import {readCrossBridgePrices} from './cross-bridge-prices.js'
import {sumPrivyTransactionGas} from './privy-transaction-gas.js'
import {checkXLayerBillingCoverage} from './xlayer-billing-guard.js'
import {inboundBridgeClient,inboundChains} from './inbound-bridge-networks.js'
import {crossBridgePair} from '../../src/pocket/lib/pocketCrossBridgeAssets.js'
import {crossBridgeSelectionKey} from '../../src/pocket/lib/pocketCrossBridgeSelection.js'
import type {CrossBridgeOperation} from './cross-bridge-operations.js'
type Review=Awaited<ReturnType<typeof openCrossBridgeReview>>
export async function listCrossBridgeOperations(owner:string,blockingOnly=false){const journal=await readDurableJson<CrossBridgeJournal>(crossBridgeJournalKey());return Object.values(journal?.crossBridge??{}).filter(r=>r.ownerId===owner&&typeof r.quoteToken==='string'&&(!blockingOnly||!crossBridgeReservationReleased(journal,r))).sort((a,b)=>Number(b.updatedAt)-Number(a.updatedAt)) as CrossBridgeOperation[]}
// A recovered operation still needs its original identity after a network is paused.
function historicalKey(i:Review['quote']['input']){
 crossBridgePair(i.source,i.destination,i.from,i.to)
 return [i.source,i.from,i.destination,i.to].join(':')
}
export function crossBridgePreview(r:Review,recovered=false){const q=r.quote,i=q.input,route=r.route;return {...(i.purpose?{purpose:i.purpose}:{}),...(q.highNetworkFee?{highNetworkFee:true}:{}),...(q.walletGasUnits?{walletGas:true,nativeFee:formatUnits(BigInt(q.walletGasUnits),18),nativeFeeAsset:'CELO'}:{}),...(route.conversion?{conversion:{from:i.from,via:'USDC' as const}}:{}),id:q.id,rail:'cross',execution:q.wallets.source.provider,provider:route.provider,selectionKey:recovered?historicalKey(i):crossBridgeSelectionKey(i),source:i.source,destination:i.destination,asset:i.from,destinationAsset:i.to,walletAddress:i.sender,destinationAddress:i.recipient,amount:formatUnits(BigInt(i.amountUnits),route.tokenIn.decimals),receive:formatUnits(BigInt(route.receiveUnits),route.tokenOut.decimals),...(q.receiveUsdValue?{receiveUsdValue:q.receiveUsdValue}:{}),minimumReceive:formatUnits(BigInt(route.minimumUnits),route.tokenOut.decimals),fee:formatUnits(BigInt(q.reimbursementUnits),route.tokenIn.decimals),total:formatUnits(BigInt(q.totalUnits),route.tokenIn.decimals),...(route.provider==='lifi'?{combinedFee:formatUnits(BigInt(q.reimbursementUnits)+BigInt(route.lifi.providerFeeUnits)+BigInt(route.lifi.integratorFeeUnits||0)+BigInt(route.lifi.bridgeFeeInputUnits||0),route.tokenIn.decimals),providerFee:formatUnits(BigInt(route.lifi.providerFeeUnits),route.tokenIn.decimals),...('providerFeeUsd' in route.lifi&&route.lifi.providerFeeUsd?{providerFeeUsd:Number(route.lifi.providerFeeUsd)}:{}),...(route.lifi.nativeValueUnits!=='0'?{nativeFee:formatUnits(BigInt(route.lifi.nativeValueUnits)+BigInt(q.walletGasUnits||0),18),nativeFeeAsset:'CELO'}:{})}:{}),expiresAt:q.expiresAt}}
export type CrossBridgeResponse={ok:boolean;quote:ReturnType<typeof crossBridgePreview>;quoteToken:string;status:string;deliveryObserved?:boolean;deliveryConfirmed?:boolean;challengeId?:string;txHash?:string;destinationTxHash?:string;amountOut?:string;refundAsset?:string;refundAmount?:string;refundNetwork?:string;refundTxHash?:string}
export async function crossBridgeResponse(op:CrossBridgeOperation):Promise<CrossBridgeResponse>{
 const review=await openCrossBridgeReview(op.quoteToken,op.ownerId,{recovery:true}),settlement=op.settlement as any,delivery=op.delivery as any
 return {ok:true,quote:crossBridgePreview(review,true),...(review.quote.walletGasUnits&&typeof op.paidGasUnits==='string'?{paidNativeFee:formatUnits(BigInt(op.paidGasUnits),18)}:{}),quoteToken:op.quoteToken,status:op.state==='source_failed'?'failed':op.state==='prepared'?'prepared':op.state==='source_confirmed'?'pending':op.state,challengeId:op.challengeId,txHash:op.sourceHash,...(op.observedDelivery&&['submitted','source_confirmed'].includes(op.state)&&Date.now()-(op.observedDelivery as any).observedAt<120_000?{deliveryObserved:true,destinationTxHash:(op.observedDelivery as any).hash,amountOut:formatUnits(BigInt((op.observedDelivery as any).amountUnits),(op.observedDelivery as any).token.decimals)}:{}),...(delivery&&['submitted','source_confirmed'].includes(op.state)?{deliveryConfirmed:true,destinationTxHash:delivery.hash,amountOut:formatUnits(BigInt(delivery.amountUnits),delivery.token.decimals)}:{}),...(settlement?{destinationTxHash:settlement.hash,...(op.state==='completed'?{amountOut:formatUnits(BigInt(settlement.amountUnits),settlement.token.decimals)}:op.state==='refunded'?{refundAsset:settlement.token.symbol,refundAmount:formatUnits(BigInt(settlement.amountUnits),settlement.token.decimals),refundNetwork:settlement.network,refundTxHash:settlement.hash}:{})}:{})}
}
export const reconcileCrossBridge=createCrossBridgeCircleSettlement({overrides:{source:async(record,review)=>{
 const op=await crossBridgeReservationStore.read(record.id)
 if(!op||op.ownerId!==record.ownerId||op.sourceHash!==record.sourceHash)throw Error('Bridge source identity changed.')
 if(review.quote.input.source==='solana'){
  if(typeof op.solanaTransaction!=='string'||typeof op.signedTransaction!=='string')throw Error('Bridge signature is still being recovered.')
  return readCrossBridgeSolanaSource(review,record.sourceHash,op.solanaTransaction,op.signedTransaction)
 }
 if(review.quote.wallets.source.provider==='privy')return readCrossBridgePrivySource(review,record.sourceHash as Hex,op.userOperationHash as Hex|undefined,{onWalletGasPaid:async units=>{
  if(!review.quote.walletGasUnits||op.paidGasUnits===units)return
  await crossBridgeReservationStore.mutate(record.id,current=>{
   if(!current||current.sourceHash!==op.sourceHash||current.ownerId!==op.ownerId)throw Error('Celo funding identity changed.')
   if(['completed','refunded','source_failed'].includes(current.state))return current
   return {...current,paidGasUnits:units}
  })
 }})
 return readCrossBridgeCircleSourceState(review,record.sourceHash)
}}})
export function crossBridgeEnabled(_owner:string,env:NodeJS.ProcessEnv=process.env){
 return env.POCKET_CROSS_BRIDGE_ENABLED==='true'
}
/** Uses the existing wallet-wide billing guard plus a transaction-bound ledger
 * for the new routes. Missing invoices/IDs never become invented zero charges. */
export async function crossBridgePolicyGuard(review:Review,env:NodeJS.ProcessEnv=process.env){
 const q=review.quote,source=q.input.source
 if(!crossBridgeEnabled(q.ownerId,env))throw Error('Cross-chain swaps are temporarily unavailable.')
 if(q.wallets.source.provider!=='privy'||q.walletGasUnits)return
 if(env.POCKET_PRIVY_TRANSACTION_BILLING_ENABLED!=='true'&&env.POCKET_PRIVY_COMBINED_BILLING_ENABLED!=='true')throw Error('Bridge sponsorship billing is unavailable.')
 const manual=await readManualBridgeRetry(retryScope(q))
 if(source==='bsc'||source==='xlayer')await checkXLayerBillingCoverage(q.wallets.source.address,{manualCrossBridgeException:manual?.originalId})
 const haltKey='pocket:cross-bridge-billing-halt:v1:'+source
 if(await readDurableJson(haltKey))throw Error('Bridge sponsorship is paused for fee reconciliation.')
 const ops=(await listCrossBridgeOperations(q.ownerId,true)).filter(o=>o.walletPaysGas!==true&&o.id!==q.id&&o.id!==manual?.originalId&&o.source===source&&o.walletAddress.toLowerCase()===q.input.sender.toLowerCase()&&o.createdAt>=Date.now()-28*86400000&&!['prepared','cancelled','not_submitted'].includes(o.state))
 if(!ops.length)return
 if(ops.some(o=>!['source_confirmed','completed','refunded','source_failed'].includes(o.state)||!o.transactionId||!o.sourceHash))throw Error('Previous bridge billing is still being verified.')
 const appId=env.PRIVY_APP_ID||env.VITE_PRIVY_APP_ID||'',secret=env.PRIVY_APP_SECRET||''
 const privySource=source as 'bsc'|'xlayer'|'celo'
 const billed=await sumPrivyTransactionGas(ops.map(o=>({transactionId:o.transactionId!,walletId:q.wallets.source.walletId,chainId:inboundChains[privySource].id,hash:o.sourceHash as Hex})),async id=>{const r=await fetch('https://api.privy.io/v1/transactions/'+encodeURIComponent(id),{headers:{'privy-app-id':appId,Authorization:'Basic '+Buffer.from(appId+':'+secret).toString('base64')},redirect:'error',signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error('Bridge billing is unavailable.');return r.json()})
 let coverage=0n
 for(const op of ops.filter(o=>o.state!=='source_failed')){const saved=await openCrossBridgeReview(op.quoteToken,q.ownerId,{recovery:true}),prices=await readCrossBridgePrices(saved.quote.input.source,saved.quote.input.from);coverage+=BigInt(saved.quote.reimbursementUnits)*prices.assetPrice.scaled8*95n/(10n**BigInt(saved.route.tokenIn.decimals)*100n*100n)}
 if(billed>coverage){await mutateDurableJson(haltKey,old=>old||{at:Date.now(),billedUsdMicros:String(billed),coverageUsdMicros:String(coverage)});throw Error('Bridge sponsorship is paused for fee reconciliation.')}
}
export function crossBridgeRuntime(review:Review,userToken:string,options:{reuseEstimateMs?:number}={}){
 const owner=review.quote.ownerId,check=crossBridgePreflight(userToken,crossBridgePolicyGuard,process.env,{},options.reuseEstimateMs)
 const preflight=async(r:Review)=>{
  const spend=await check(r),q=r.quote,source=q.input.source
  if(q.wallets.source.provider!=='circle'||source==='solana')return spend
  const prior=(await listCrossBridgeOperations(owner,true)).filter(o=>o.id!==q.id&&o.source===source&&o.walletAddress.toLowerCase()===q.input.sender.toLowerCase()&&o.state==='submitted'&&!!o.sourceHash)
  if(!prior.length)return spend
  // Prove prior debits only when reserving them again could reject this amount.
  const saved=await Promise.all(prior.map(async o=>({o,r:await openCrossBridgeReview(o.quoteToken,owner,{recovery:true})})))
  const sameAsset=saved.filter(v=>v.r.quote.input.from===spend.asset)
  if(BigInt(spend.units)+sameAsset.reduce((sum,v)=>sum+BigInt(v.r.quote.totalUnits),0n)<=BigInt(spend.balance))return spend
  const client=inboundBridgeClient(source),proofs:Array<{id:string;hash:string;height:bigint;blockHash:string}>=[]
  for(const {o,r:old} of sameAsset){
   try{
    const proof=await readIncludedBridgeDebit(source as Parameters<typeof readIncludedBridgeDebit>[0],o.sourceHash!,async(receipt,trace)=>proveCrossBridgeCircleSource(old,o.sourceHash!,receipt,trace))
    proofs.push({id:o.id,hash:o.sourceHash!,height:BigInt(proof.blockNumber),blockHash:proof.blockHash})
   }catch{/* Unproven debits keep their amount reserved. */}
  }
  if(!proofs.length)return spend
  const token=r.route.tokenIn,address=q.input.sender as Hex,head=await client.getBlock()
  if(await client.getChainId()!==inboundChains[source].id)throw Error('Bridge network changed.')
  const balance=token.native?await client.getBalance({address,blockNumber:head.number}):await client.readContract({address:token.address as Hex,abi:parseAbi(['function balanceOf(address) view returns(uint256)']),functionName:'balanceOf',args:[address],blockNumber:head.number})
  const included:Record<string,string>={}
  for(const p of proofs)if(p.height<=head.number&&(await client.getBlock({blockNumber:p.height})).hash===p.blockHash)included[p.id]=p.hash
  if((await client.getBlock({blockNumber:head.number})).hash!==head.hash)return spend
  return {...spend,balance:String(balance),included}
 }
 // This shared preflight freshly validates both wallets on every invocation.
 // Avoid a second sequential lookup in the wrapper; dispatch checks remain.
 const validation={preflightRevalidatesWallets:true}
 if(review.quote.input.source==='solana')return createCrossBridgeSolanaRuntime(owner,userToken,preflight,validation)
 if(review.quote.wallets.source.provider==='privy')return createCrossBridgePrivyRuntime(owner,preflight,validation)
 return createCrossBridgeCircleRuntime(owner,userToken,preflight,validation)
}
