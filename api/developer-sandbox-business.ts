import {formatUnits,parseUnits} from 'viem'
// Business sandbox models the proposed 1% fee independently of live pricing.
const SIMULATED_BUSINESS_BPS=100n
import {applyMarketplaceCommand,createMarketplaceBook,createMarketplacePlan,type AllocationInput} from './marketplace/accounting.js'
import type {SandboxBusiness} from '../src/lib/developerSandbox.js'

// Replay only synthetic events. No provider, production ledger or customer identifiers.
export function businessFixture(id:string,amount:string,channel:SandboxBusiness['channel'],commissionBps:number,stage:SandboxBusiness['stage'],payout?:SandboxBusiness['payout']):SandboxBusiness{
 const principal=parseUnits(amount,6)
 const fee=principal*SIMULATED_BUSINESS_BPS/10000n
 const commission=principal*BigInt(commissionBps)/10000n
 if(fee<=0n)throw Object.assign(Error('Payment is too small for Business checkout.'),{status:400})
 const display=(v:bigint)=>formatUnits(v,6)
 const allocations:AllocationInput[]=[{id:'merchant',amount:display(principal-commission),role:'seller',settlement:'wallet_usdc',sellerId:'test_seller',beneficiaryId:'test_merchant'}]
 if(commission)allocations.push({id:'commission',role:'platform',settlement:'wallet_usdc',amount:display(commission),sellerId:'test_seller',beneficiaryId:'test_commission'})
 const projectId='test_business'
 const plan=createMarketplacePlan({projectId,paymentId:id,amount,network:'base',asset:'USDC',allocations})
 let book=createMarketplaceBook(plan)
 if(stage!=='unfunded'){
  book=applyMarketplaceCommand(book,projectId,'test_fund',{type:'fund',asset:'USDC',network:'base',amountUnits:String(principal),evidenceId:id})
  if(stage==='available')book=applyMarketplaceCommand(book,projectId,'test_release',{type:'release_batch',authorization:{credentialId:'test_only',businessReference:id},releases:plan.allocations.map(a=>({allocationId:a.id,amountUnits:a.amountUnits}))})
 }
 if(payout){
  if(stage!=='available')throw Error('Release earnings before simulating a withdrawal.')
  const operationId='test_withdrawal'
  book=applyMarketplaceCommand(book,projectId,'test_reserve',{type:'reserve',allocationId:'merchant',amountUnits:String(principal-commission),kind:'payout',operationId})
  if(payout!=='reserved')book=applyMarketplaceCommand(book,projectId,'test_result',{type:'result',operationId,status:payout,evidenceId:'test_result_'+id})
 }
 return {channel,commissionBps,stage,payout,fee:display(fee),total:display(principal+fee),balances:book.balances.map(b=>({role:b.allocationId==='merchant'?'merchant':'commission',pending:display(BigInt(b.pending)),available:display(BigInt(b.available)),reserved:display(BigInt(b.reserved)),paid:display(BigInt(b.paid))}))}
}
