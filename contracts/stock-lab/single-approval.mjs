import {deploymentChecks} from './deployment.mjs'
import {findCirclePocketAction,cashStockEvent} from '../../api/circle-pocket-action-journal.ts'
import {isAddress,isAddressEqual} from 'viem'
import {stockCashReview} from './cash-review.mjs'
import {attachEligibility} from './eligibility.mjs'
import {stockCashSpec} from '../../api/pocket/base-stock-funding.ts'
import {baseStocks} from '../../api/pocket/base-stock-assets.ts'
import {directHash,directTyped} from '../../api/pocket/base-earn-direct.ts'
import {reserveCashPurchase} from '../../api/pocket/base-stock-cash-journal.mjs'

// Server only. The application retains the full review. The phone returns an ID and one
// signed Gateway intent. No Permit2, wallet-funding or secondary swap fallback.
export function singleApprovalPurchase(deps){
 const {wrapper,codeHash,signedEligibility,clock,orders,journal,rpc}=deps
 const checks=deploymentChecks(rpc,{wrapper,codeHash,venue:deps.venue,venueHash:deps.venueHash,
   policy:signedEligibility?.policy,policyHash:deps.policyHash,reviewer:signedEligibility?.reviewer})
 const reviews=stockCashReview({...deps,policy:async(...args)=>await checks.policy(...args)&&await deps.policy(...args)})
 const unavailable={state:'unavailable'}
 const checking={state:'checking'}
 const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
 const payment=id=>'stock-direct:'+id
 async function reconstruct(saved){
   if(!saved||saved.order.symbol!=='NVDAc'||!signedEligibility)throw Error('Invalid stock review')
   const spec=await attachEligibility(stockCashSpec(saved.order,wrapper,clock()),saved.proof,signedEligibility)
   const intent=directTyped(spec,saved.limit,saved.height)
   if(directHash(spec)!==saved.transferHash||intent.digest!==saved.digest)throw Error('Review changed')
   return {spec,intent}
 }
 async function prepare(owner,symbol,inputUnits){
   if(!owner||symbol!=='NVDAc'||!signedEligibility||!isAddress(wrapper)||!await checks.deploymentReady())return unavailable
   const r=await reviews.prepare(owner,inputUnits)
   if(r.state!=='preview'){
    if(['ineligible','policy-unavailable','expired'].includes(r.state))deps.report?.(r.state)
    return {state:r.state}
   }
   const {saved}=r
   await reconstruct(saved)
   const id=await orders.save(owner,structuredClone(saved))
   if(!validId(id))return unavailable
   const {order,digest,proof,height}=saved
   return {state:'review',orderId:id,order,digest,proof,height,limit:saved.limit,maxDebit:r.maxDebit,estimatedFee:r.estimatedFee}
 }
 async function confirm(owner,id,{userToken,signature,approval}){
   if(!validId(id)||!owner||!userToken||!signature||!approval)return unavailable
   const saved=structuredClone(await orders.read(owner,id))
   if(!saved||saved.owner!==owner)return unavailable
   if(await journal.lookup(owner,payment(id)))return checking
   if(clock()>=saved.order.deadline)return {state:'expired'}
   if(!await checks.deploymentReady())return unavailable
   const {spec,intent}=await reconstruct(saved)
   const verified=await reviews.validate(saved,{owner,userToken,signature})
   if(verified.state!=='validated')return {state:verified.state}
   const {order}=saved
   const sources=[{domain:6,depositor:order.wallet.toLowerCase()}]
   if(order.chain==='arc')sources.push({domain:26,depositor:order.source.toLowerCase()})
   else if(!isAddressEqual(order.wallet,order.source))return unavailable
   const quote={order,wrapper,stock:baseStocks.NVDAc.address,specs:[spec]}
   const cursor=await rpc.getBlockNumber({cacheTime:0})
   if(typeof cursor!=='bigint'||cursor<=0n)return unavailable
   let failure='unavailable'
   try{
     const result=await journal.start({owner,payment:payment(id),sources,review:async()=>{
       const reservation=await reserveCashPurchase({owner,orderId:id,quote},{
         rpc,env:{POCKET_BASE_STOCK_WRAPPER:wrapper,POCKET_BASE_STOCK_WRAPPER_CODE_HASH:codeHash},
         links:deps.links,save:deps.save,eligible:deps.eligible,
         validate:async()=>clock()+5<order.deadline&&await deps.consume(approval,owner)===true
       })
       if(!reservation)throw Error('Stock purchase unavailable')
       failure='checking'
       return {total:order.inputUnits,expiresAt:order.deadline*1000,
         proofs:[{domain:spec.sourceDomain,source:spec.sourceDepositor.toLowerCase(),units:order.inputUnits,
          hash:saved.transferHash,cursor:String(cursor),minter:'0x'+spec.destinationContract.slice(-40),
          token:'0x'+spec.destinationToken.slice(-40),recipient:wrapper.toLowerCase()}]}
     },submit:async()=>{
       const response=await deps.request('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{
         method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},
         signal:AbortSignal.timeout(12000),body:JSON.stringify([{burnIntent:intent.data.message,signature,contractSigner:true}])})
       if(!response.ok)throw Error('Check transfer')
       const result=await response.json()
       if(typeof result.transferId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(result.transferId))
         await orders.recordTransfer(owner,id,result.transferId)
     }})
     return result.state==='busy'?{state:'busy'}:checking
   }catch{return {state:failure}}
 }
 // Only the Gateway delivery journal can provide the destination transaction.
 async function correlate(owner,id){
   if(!owner||!validId(id))return unavailable
   const saved=await orders.read(owner,id)
   if(!saved||saved.owner!==owner)return unavailable
   const r=await journal.lookup(owner,payment(id))
   if(!r)return {state:clock()>=saved.order.deadline?'expired':'review'}
   if(r.state!=='funded'||r.transactions?.length!==1)return checking
   const txHash=r.transactions[0]
   const row=await (deps.find??findCirclePocketAction)(owner,'base-stock:'+id,'wallet.base-stock')
   if(!row||row.ownerId!==owner||row.metadata?.cashOrderId!==saved.transferHash||!/^0x[a-f0-9]{64}$/i.test(txHash))return checking
   const {txHash:prior,...metadata}=row.metadata
   if(prior&&prior!==txHash)return checking
   if(row.status==='completed'&&prior===txHash&&metadata.filledStockUnits&&metadata.settledAt)return {state:'completed',received:metadata.filledStockUnits}
   if(row.status==='submitted'&&prior===txHash)return {state:'submitted'}
   const recorded=await (deps.save??cashStockEvent)({owner,orderId:id,metadata,txHash})
   return recorded?{state:'submitted'}:checking
 }
 return {prepare,confirm,correlate}
}
