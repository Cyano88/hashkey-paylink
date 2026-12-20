import {getAddress} from 'viem'
import {managedReviewer} from './managed-reviewer.mjs'
import {deploymentChecks} from './deployment.mjs'
import {singleApprovalPurchase} from './single-approval.mjs'
import {purchaseHandler} from './http.mjs'
import {cashStockOrders} from './order-store.mjs'
import {multiJournal} from '../../api/pocket/gateway-multi-journal.mjs'
import {linkedSources} from '../../api/pocket/gateway-unified.ts'

// Bind once on server startup. Explicit pins and policy decisions are mandatory.
export async function managedPurchaseHandler(deps){
 const {rpc,wrapper,clock,eligible,policy,readLink,verify,query,env=process.env}=deps
 const reviewer=getAddress('0xE48a08A19Fe2f8014d64A7ca75d6Ea003b5389D9')
 if(env.POCKET_BASE_STOCK_REVIEWER&&getAddress(env.POCKET_BASE_STOCK_REVIEWER)!==reviewer)
   throw Error('Stock reviewer mismatch')
 const verifier=env.POCKET_BASE_STOCK_POLICY
 const checks=deploymentChecks(rpc,{...deps,reviewer,policy:verifier})
 if(!await checks.deploymentReady())throw Error('Stock deployment unavailable')
 const links=owner=>linkedSources(owner,readLink)
 const signedEligibility=await managedReviewer({wrapper,policy:verifier,reviewer,clock,env,
  async authorize(owner,order,id){
   const {base,sources}=await links(owner)
   return base?.depositor.toLowerCase()===order.wallet.toLowerCase()&&
    sources.some(s=>s.domain===(order.chain==='arc'?26:6)&&s.depositor.toLowerCase()===order.source.toLowerCase())&&
    await eligible(owner,order.symbol,'buy')===true&&await policy(id,order.wallet,order.symbol)===true&&
    await checks.policy(id,order.wallet,order.symbol)
  }})
 return purchaseHandler(singleApprovalPurchase({...deps,signedEligibility,links,
  orders:cashStockOrders(query),journal:multiJournal(query)}),verify)
}
