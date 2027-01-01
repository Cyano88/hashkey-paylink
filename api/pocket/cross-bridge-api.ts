import {unavailable,supportedLifiPair} from './bridge-provider-policy.js'
import {crossBridgePrivyRequest} from './cross-bridge-privy-runtime.js'
import {fetchCrossBridgeRelayReview} from './cross-bridge-provider.js'
import {resolveCrossBridgeWallets} from './cross-bridge-wallets.js'
import {relayBridgeAppFee} from './relay-bridge-app-fee.js'
import {assertCrossBridgeRollout} from '../../src/pocket/lib/pocketCrossBridgeAssets.js'
import type {Request,Response} from 'express'
import {formatUnits,parseUnits} from 'viem'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {hasRenderDurableStore} from '../render-durable-store.js'
import {openCrossBridgeReview} from './cross-bridge-review.js'
import {quoteCrossBridgeOwned} from './cross-bridge-quote.js'
import {crossBridgeReservationStore} from './cross-bridge-reservation.js'
import {crossBridgeEnabled,crossBridgePreview,crossBridgeResponse,crossBridgeRuntime,listCrossBridgeOperations,reconcileCrossBridge} from './cross-bridge-runtime.js'
import {crossBridgeNetwork,crossBridgePair,CROSS_BRIDGE_ROLLOUT_NETWORKS} from '../../src/pocket/lib/pocketCrossBridgeAssets.js'
import type {CrossBridgeOperation} from './cross-bridge-operations.js'
import {recoverLayerSwapSource,readCrossBridgeCircleSourceState} from './cross-bridge-circle-source.js'
import {cashBridgeRoute} from './cross-bridge-provider.js'
const defaults={canFundArc:async(owner:string)=>(await import('./gateway-review.js')).canFundArcCash(owner),identity:verifiedPrivyUser,durable:hasRenderDurableStore,enabled:crossBridgeEnabled,quote:quoteCrossBridgeOwned,open:openCrossBridgeReview,store:crossBridgeReservationStore,runtime:crossBridgeRuntime,list:listCrossBridgeOperations,reconcile:reconcileCrossBridge,response:crossBridgeResponse}
/** No client-supplied wallets, fee policy, calls, source proof or settlement. */
export function createCrossBridgeHandler(overrides:Partial<typeof defaults>={}){
 const d={...defaults,...overrides}
 return async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','private, no-store')
  const startedAt=Date.now()
  try{
   if(!['GET','POST'].includes(req.method))return res.status(405).json({ok:false,error:'Method not allowed.'})
   const {userId:owner}=await d.identity(req)
   if(!d.durable())return res.status(503).json({ok:false,error:'Bridge recovery storage is unavailable.'})
   if(req.method==='GET'&&req.query?.capabilities==='1')return res.json({ok:true,enabled:d.enabled(owner),networks:CROSS_BRIDGE_ROLLOUT_NETWORKS})
   if(req.method==='GET')return res.json({ok:true,enabled:d.enabled(owner),networks:CROSS_BRIDGE_ROLLOUT_NETWORKS,pending:await Promise.all((await d.list(owner)).filter(r=>!['prepared','cancelled','not_submitted'].includes(r.state)).slice(0,50).map(d.response))})
   const b=req.body||{},action=b.action
   if(!['preview','quote','prepare','submit','signed','status','cancel'].includes(action))return res.status(400).json({ok:false,error:'Unsupported bridge action.'})
   if(['preview','quote','prepare','submit'].includes(action)&&!d.enabled(owner))return res.status(409).json({ok:false,error:'Cross-chain swaps are temporarily unavailable.'})
   if(action==='quote'||action==='preview'){
    const source=crossBridgeNetwork(b.source),destination=crossBridgeNetwork(b.destination),pair=crossBridgePair(source,destination,b.from,b.to)
    if(!supportedLifiPair({source,destination,from:b.from,to:b.to,purpose:b.purpose}))return res.status(503).json(unavailable)
    if(typeof b.amount!=='string'||!new RegExp('^\\d{1,20}(?:\\.\\d{1,'+pair.tokenIn.decimals+'})?$').test(b.amount))return res.status(400).json({ok:false,error:'Enter a valid amount.'})
    if(b.purpose!==undefined&&(b.purpose!=='cash'||!cashBridgeRoute(source,destination,b.to)))return res.status(400).json({ok:false,error:'Choose a supported cash funding route.'})
    if(action==='preview'){
     assertCrossBridgeRollout(source,destination)
     const amountUnits=parseUnits(b.amount,pair.tokenIn.decimals)
     if(amountUnits<=0n)return res.status(400).json({ok:false,error:'Enter an amount above zero.'})
     const wallets=await resolveCrossBridgeWallets(owner,source,destination)
     const input={source,destination,from:b.from,to:b.to,amountUnits:String(amountUnits),sender:wallets.source.address,recipient:wallets.destination.address,...(b.purpose==='cash'?{purpose:'cash' as const}:{})}
     const {route}=await fetchCrossBridgeRelayReview(input,process.env.RELAY_API_KEY||'',fetch,relayBridgeAppFee(process.env))
     const receiveUsdValue=route.lifi.receiveUsdValue
     return res.json({ok:true,estimate:{source,destination,from:b.from,to:b.to,amount:b.amount,receive:formatUnits(BigInt(route.receiveUnits),pair.tokenOut.decimals),...(receiveUsdValue?{receiveUsdValue}:{}),expiresAt:route.expiresAt}})
    }
    // Privy does not currently offer app-paid gas for the Celo sender.
    // Keep the new return bridge available for price previews and existing status reads.
    if(source==='celo'&&destination==='base'&&b.from==='cNGN'&&b.to==='USDC'&&!b.purpose)
     return res.status(422).json({ok:false,code:'bridge_preview_only',error:'Preview only.'})
    if(b.purpose==='cash'&&destination==='arc'&&!await d.canFundArc(owner))return res.status(409).json({ok:false,error:'Check your Arc wallet and any pending top-up before adding cash.'})
    const saved=await d.quote({ownerId:owner,source,destination,from:b.from,to:b.to,amountUnits:String(parseUnits(b.amount,pair.tokenIn.decimals)),circleUserToken:typeof b.circleUserToken==='string'?b.circleUserToken:undefined,maximum:b.maximum===true,walletGas:b.walletGas===true,...(b.purpose==='cash'?{purpose:'cash' as const}:{})})
    const opened=await d.open(saved.quoteToken,owner)
    return res.json({ok:true,quote:crossBridgePreview(opened),quoteToken:saved.quoteToken,sufficientBalance:true,...(opened.quote.input.purpose==='cash'&&(opened.quote.walletGasUnits||['xlayer','bsc'].includes(opened.quote.input.source))&&opened.quote.wallets.source.provider==='privy'?{signingRequest:crossBridgePrivyRequest(opened,process.env.PRIVY_APP_ID||process.env.VITE_PRIVY_APP_ID||'')}:{})})
   }
   const token=typeof b.quoteToken==='string'?b.quoteToken:'',review=await d.open(token,owner,{recovery:!['prepare','submit'].includes(action)}),id=review.quote.id
   if(['prepare','submit','signed'].includes(action)&&review.route.provider!=='lifi')return res.status(503).json(unavailable)
   if(action==='prepare'&&review.quote.input.purpose==='cash'&&review.quote.input.destination==='arc'&&!await d.canFundArc(owner))return res.status(409).json({ok:false,error:'Check your Arc wallet and any pending top-up before adding cash.'})
   if(['prepare','submit'].includes(action)&&review.quote.input.source==='celo'&&review.quote.input.purpose==='cash'&&review.quote.wallets.source.provider==='privy'&&!review.quote.walletGasUnits)
    return res.status(422).json({ok:false,code:'celo_cash_preview_only',error:'Cash top-ups from Celo are currently unavailable.'})
   const existing=action==='prepare'?undefined:await d.store.read(id)
   if(existing&&(existing.ownerId!==owner||existing.quoteToken!==token))throw Error('Bridge owner or review changed.')
   const userToken=typeof b.circleUserToken==='string'?b.circleUserToken:''
   if(action==='prepare'){
    const combined=b.dispatch===true
    if(combined&&review.quote.wallets.source.provider==='privy'&&(review.quote.walletGasUnits||['xlayer','bsc'].includes(review.quote.input.source))&&review.quote.input.purpose==='cash'){
     const approval=req.headers['x-pocket-payment-approval']
     const runtime=d.runtime(review,'')
     if(!('prepareAuthorizedCash' in runtime)||typeof approval!=='string'||!approval||typeof b.authorization!=='string'||!b.authorization||b.authorization.length>16000)throw Error('Confirm the top-up in your wallet.')
     const op=await runtime.prepareAuthorizedCash(token,approval,b.authorization)
     return res.json(await d.response(op))
    }
    if(combined&&review.quote.wallets.source.provider!=='circle')throw Error('This bridge requires wallet authorization.')
    const approval=req.headers['x-pocket-payment-approval'],runtime=d.runtime(review,userToken,combined?{reuseEstimateMs:2000}:{})
    let op:CrossBridgeOperation
    try{
     const approved=typeof approval==='string'?approval:''
     op=combined&&'prepareAndSubmit' in runtime?await runtime.prepareAndSubmit(token,approved):await runtime.prepare(token,approved)
    }catch(error){
     if((error as {code?:string}).code==='wallet_action_pending'){
      // Recheck the prior transfer only. The current quote and approval are never replayed.
      try{
       const prior=(await d.list(owner,true)).find(row=>row.id!==id&&row.state==='submitted'&&row.sourceHash&&row.source===review.quote.input.source&&row.walletAddress===review.quote.wallets.source.address)
       if(prior)await d.reconcile(owner,prior.id)
      }catch{/* The reservation stays in force when proof is unavailable. */}
     }
     throw error
    }
    if(combined&&op.state==='prepared')op=await runtime.submit(id,'')
    const solanaTransaction='solanaTransaction' in op?op.solanaTransaction:undefined
    return res.json({...await d.response(op),...(typeof solanaTransaction==='string'?{transaction:solanaTransaction,lastValidBlockHeight:'lastValidBlockHeight' in op?op.lastValidBlockHeight:undefined}:{}),...('request' in runtime&&op.state==='prepared'?{request:await runtime.request(id)}:{})})
   }
   if(!existing)return res.json({ok:true,status:'not_submitted'})
   let op=existing as CrossBridgeOperation
   if(action==='status'&&review.route.provider==='lifi'&&review.route.lifi.tool==='layerswap'&&!op.verifiedOuterSender&&['pending','submitting','submitted','source_confirmed'].includes(op.state)){
    try{
     const proof=await recoverLayerSwapSource(review,op.sourceHash)
     if(proof)op=await d.store.mutate(id,current=>{
      if(!current||current.ownerId!==owner||current.quoteToken!==token)throw Error('Bridge identity changed.')
      if(!['pending','submitting','submitted','source_confirmed'].includes(current.state)||current.sourceHash&&current.sourceHash!==proof.hash)return current
      return {...current,sourceHash:proof.hash,verifiedOuterSender:proof.sender,state:current.state==='source_confirmed'?'source_confirmed':'submitted',updatedAt:Date.now()}
     }) as CrossBridgeOperation
    }catch{/* Keep polling when the canonical debit cannot yet be verified. */}
   }
   if(action==='cancel'&&!op.sourceHash&&review.quote.wallets.source.provider==='circle'&&review.quote.input.source!=='solana'&&userToken)op=await d.runtime(review,userToken).status(id)
   const expiredPreparation=(row:CrossBridgeOperation)=>review.quote.input.source==='solana'&&row.state==='prepared'&&row.expiresAt<=Date.now()&&!row.challengeId&&!row.transactionId&&!row.userOperationHash&&!row.signedTransaction&&!row.sourceHash
   if(action==='status'&&expiredPreparation(op)){
    const resolved=await d.store.mutate(id,current=>{
     if(!current||current.ownerId!==owner||current.quoteToken!==token)throw Error('Bridge identity changed.')
     return expiredPreparation(current as CrossBridgeOperation)?{...current,state:'not_submitted',updatedAt:Date.now()}:current
    })
    return res.json(await d.response(resolved as CrossBridgeOperation))
   }
   if(action==='cancel'){
    const cancelled=await d.store.mutate(id,current=>{
     if(!current||current.ownerId!==owner||current.quoteToken!==token)throw Error('Bridge identity changed.')
     const unsigned=current.state==='prepared'||review.quote.input.source==='solana'&&['submitting','pending'].includes(current.state)&&!current.signedTransaction&&!current.sourceHash
     return unsigned?{...current,state:'cancelled',updatedAt:Date.now()}:current
    })
    return res.json(await d.response(cancelled as CrossBridgeOperation))
   }
   if(action==='submit'){
    const runtime=d.runtime(review,userToken)
    op=await runtime.submit(id,typeof b.authorization==='string'?b.authorization:'')
   }else if(action==='signed'){
    const runtime=d.runtime(review,userToken)
    if(!('signed' in runtime)||typeof runtime.signed!=='function'||typeof b.signedTransaction!=='string')return res.status(400).json({ok:false,error:'Invalid signed bridge.'})
    op=await runtime.signed(id,b.signedTransaction)
   }else if(action==='status'&&!op.sourceHash){
    if(review.quote.wallets.source.provider==='privy'||userToken)op=await d.runtime(review,userToken).status(id)
    if(!op.sourceHash&&review.quote.input.source!=='solana'&&review.quote.wallets.source.provider==='circle'&&typeof b.txHash==='string'&&/^0x[0-9a-f]{64}$/i.test(b.txHash)){
     try{await readCrossBridgeCircleSourceState(review,b.txHash);op=await d.store.mutate(id,current=>{if(!current||current.ownerId!==owner||current.quoteToken!==token)throw Error('Bridge changed.');if(!['pending','submitting'].includes(current.state))return current;return {...current,sourceHash:b.txHash,state:'submitted',updatedAt:Date.now()}}) as CrossBridgeOperation}catch{/* Candidate hash is not source proof. */}
    }
   }
   if(op.sourceHash){try{op=await d.reconcile(owner,id) as CrossBridgeOperation}catch{/* Keep the journaled state while proof is unavailable. */}}
   return res.json(await d.response(op))
  }catch(error){const e=error as Error&{status?:number;code?:string;maximumAmountUnits?:string;estimate?:unknown;feeCheck?:unknown};if(['cross_bridge_fee_changed','cross_bridge_fee_unavailable','pocket_fee_limit'].includes(e.code||'')&&e.feeCheck)console.warn('pocket_bridge_fee_recheck',JSON.stringify({action:req.body?.action,check:e.feeCheck}));if(/https?:\/\/|RPC Request failed|monthly capacity limit|Request body:/i.test(e.message)||String(e.code)==='429')return res.status(503).json({ok:false,code:'bridge_provider_unavailable',error:'The conversion service is temporarily unavailable. Try again shortly.'});return res.status(e.status&&e.status>=400&&e.status<=599?e.status:409).json({ok:false,error:e.message||'Bridge is temporarily unavailable.',...(e.code?{code:e.code}:{}),...(e.code==='insufficient_balance'&&e.estimate?{estimate:e.estimate}:{}),...(e.maximumAmountUnits?{maximumAmountUnits:e.maximumAmountUnits}:{})})}finally{if(['preview','quote','prepare','submit'].includes(req.body?.action))console.info('pocket_bridge_timing',JSON.stringify({action:req.body.action,combined:req.body.dispatch===true,durationMs:Date.now()-startedAt}))}
 }
}
export default createCrossBridgeHandler()
