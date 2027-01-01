import {cashBridgePurpose} from '../../src/pocket/lib/pocketCashBridgePurpose.js'
import {unavailable} from './bridge-provider-policy.js'
import {solanaBridgeWallets} from './solana-external-bridge-wallets.js'
import {reconcileSolanaExternalBridge} from './solana-external-bridge-settlement.js'
import type {Request,Response} from 'express'
import {Connection} from '@solana/web3.js'
import {formatUnits} from 'viem'
import {getRpc} from '../relay-solana.js'
import {verifiedPrivyUser,readCircleLink} from '../privy-circle-link.js'
import {readDurableJson,queryDurablePostgres,hasRenderDurableStore} from '../render-durable-store.js'
import {createSolanaUsdtBridgeState,type SolanaUsdtBridgeRecord} from './solana-usdt-bridge-state.js'
import {reconcileSolanaUsdtSettlement} from './solana-usdt-bridge-settlement.js'
import {recordCirclePocketAction} from '../circle-pocket-action-journal.js'

export const solanaUsdtBridgeEnabled=()=>false
export function solanaUsdtBridgePreview(r:SolanaUsdtBridgeRecord){const q=r.quote;return {
 quote:{...(r.purpose?{purpose:r.purpose}:{}),id:r.id,asset:q.asset,...(['bsc','xlayer'].includes(q.destination)?{rail:q.destination}:{}),source:'solana',destination:q.destination,walletAddress:r.walletAddress,destinationAddress:r.destinationAddress,amount:formatUnits(BigInt(q.amountUnits),6),receive:formatUnits(BigInt(q.receiveUnits),q.destination==='bsc'?18:6),minimumReceive:formatUnits(BigInt(q.minimumUnits),q.destination==='bsc'?18:6),fee:formatUnits(BigInt(q.providerFeeUnits)+BigInt(q.networkFeeUnits),6),total:formatUnits(BigInt(q.totalUnits),6),networkFeeUnits:q.networkFeeUnits,expiresAt:q.expiresAt},
 quoteToken:'solana:'+r.id,challengeId:r.challengeId,txHash:r.signature,sourceConfirmed:r.phase==='source_confirmed',awaitingApproval:r.phase==='awaiting_approval',
}}
export async function listPendingSolanaUsdtBridges(ownerId:string){
 if(!hasRenderDurableStore())return []
 await readDurableJson('hashpaylink:solana-usdt-bridge:schema-check')
 const rows=await queryDurablePostgres<{value:SolanaUsdtBridgeRecord}>("select value from render_durable_kv where store_key like 'hashpaylink:solana-usdt-bridge:v1:%' and value->>'ownerId'=$1 and value->>'phase' in ('authorizing','awaiting_approval','signed','submitted','source_confirmed') order by updated_at desc limit 20",[ownerId])
 return rows.rows.map(row=>solanaUsdtBridgePreview(row.value))
}
async function journal(r:SolanaUsdtBridgeRecord){
 if(!r.signedTransaction)return
 await recordCirclePocketAction({ownerId:r.ownerId,idempotencyKey:'pocket:solana-usdt-bridge:'+r.id,action:r.quote.destination==='bsc'?'wallet.bsc-bridge':r.quote.destination==='xlayer'?'wallet.xlayer-bridge':'wallet.usdt-bridge',status:r.phase==='completed'?'completed':['source_failed','refunded'].includes(r.phase)?'failed':'submitted',resourceId:r.id,metadata:{...cashBridgePurpose(r.purpose,r.quote.destination),quoteToken:'solana:'+r.id,provider:'relay',assetSymbol:r.quote.asset,source:'solana',destination:r.quote.destination,destinationAddress:r.destinationAddress,amount:formatUnits(BigInt(r.quote.amountUnits),6),txHash:r.signature||'',...(r.settlement?{destinationTxHash:r.settlement.transactionHash,...(r.phase==='completed'?{settledAmountUnits:r.settlement.amountUnits}:{}),...(r.phase==='refunded'?{paymentState:'refunded',refundTxHash:r.settlement.transactionHash,refundAsset:r.settlement.asset||r.quote.asset,refundAmount:formatUnits(BigInt(r.settlement.amountUnits),r.settlement.network==='bsc'?18:6),refundNetwork:r.settlement.network}:{})}:{})}})
}
const defaultDependencies={externalWallets:solanaBridgeWallets,reconcileExternal:reconcileSolanaExternalBridge,verifyUser:verifiedPrivyUser,state:createSolanaUsdtBridgeState,readLink:readCircleLink,enabled:solanaUsdtBridgeEnabled,reconcile:reconcileSolanaUsdtSettlement,journal,rpc:()=>new Connection(getRpc(),'confirmed')}
export async function recoverSolanaUsdtBridge(ownerId:string,id:string,deps=defaultDependencies){
 const state=deps.state();let current=await state.read(ownerId,id)
 if(current.phase==='cancelled')return {ok:true,status:'cancelled'}
 if(!current.signedTransaction&&['quoted','authorizing','awaiting_approval'].includes(current.phase)&&current.quote.expiresAt<=Date.now())current=await state.expireUnsigned(ownerId,id,await deps.rpc().getBlockHeight('confirmed'))
 // An expired unsigned approval never became a transfer. Do not report it as
 // a failed payment when a client recovers an old draft on page entry.
 if(current.phase==='source_failed'&&!current.signedTransaction&&!current.signature)return {ok:true,status:'not_submitted',reason:'approval_expired'}
 if(current.signedTransaction){await deps.journal(current);current=await state.submit(ownerId,id,deps.rpc())}
 if(['source_confirmed','completed','refunded'].includes(current.phase)){
  const result=await (['bsc','xlayer'].includes(current.quote.destination)?deps.reconcileExternal(ownerId,id):deps.reconcile(ownerId,id))
  await deps.journal(await state.read(ownerId,id))
  return {ok:true,...result,...(result.status==='completed'&&'settlement' in result&&result.settlement?{amountOut:formatUnits(BigInt(result.settlement.amountUnits),result.settlement.network==='bsc'?18:6)}:{}),...('settlement' in result&&result.settlement&&result.status==='refunded'?{refundAsset:result.settlement.asset||current.quote.asset,refundAmount:formatUnits(BigInt(result.settlement.amountUnits),result.settlement.network==='bsc'?18:6),refundNetwork:result.settlement.network,refundTxHash:result.settlement.transactionHash}:{}),txHash:current.signature,sourceConfirmed:true,destinationTxHash:'settlement' in result?result.settlement?.transactionHash:undefined}
 }
 await deps.journal(current)
 return {ok:true,status:current.phase==='source_failed'?'failed':current.phase==='quoted'?'not_submitted':current.phase==='awaiting_approval'?'awaiting_approval':'pending',txHash:current.signature,challengeId:current.challengeId}
}
export function createSolanaUsdtBridgeHandler(overrides:Partial<typeof defaultDependencies>={}){
 const deps={...defaultDependencies,...overrides}
 return async function solanaUsdtBridgeHandler(req:Request,res:Response){
 res.setHeader('Cache-Control','no-store')
 try{
  if(req.method!=='POST')return res.status(405).json({ok:false,error:'Method not allowed.'})
  const identity=await deps.verifyUser(req),state=deps.state(),body=req.body||{}
  if(body.action!=='status'&&body.action!=='cancel')return res.status(503).json(unavailable)
  if(typeof body.quoteToken!=='string'||!body.quoteToken.startsWith('solana:'))return res.status(400).json({ok:false,error:'Invalid bridge request.'})
  const id=body.quoteToken.slice(7);await state.read(identity.userId,id)
  if(body.action==='cancel'){const saved=await state.cancelUnsigned(identity.userId,id);if(saved.phase==='cancelled')return res.json({ok:true,status:'cancelled'});return res.json(await recoverSolanaUsdtBridge(identity.userId,id,deps))}
  return res.json(await recoverSolanaUsdtBridge(identity.userId,id,deps))
 }catch(error){return res.status((error as any)?.status===404?404:409).json({ok:false,error:error instanceof Error?error.message:'Bridge is temporarily unavailable. Your saved transfer is retained.',...((error as any)?.maximumAmountUnits?{maximumAmountUnits:(error as any).maximumAmountUnits}:{})})}
 }
}
export default createSolanaUsdtBridgeHandler()
