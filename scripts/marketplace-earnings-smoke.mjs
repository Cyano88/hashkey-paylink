import assert from 'node:assert/strict'
import {sellerScopes,earningsByAsset,earningsHistory} from '../api/marketplace/earnings.ts'
import {createMarketplaceBook,createMarketplacePlan,applyMarketplaceCommand} from '../api/marketplace/accounting.ts'
import {marketplacePortalBalances} from '../api/marketplace/portal-balances.ts'
const projectId='project_a',sellerId='someone'
const link={projectId,sellerId,owner:'alice',consentedAt:12}
const links=[link,{...link,projectId:'project_b',owner:'bob'},{...link,sellerId:'old',revokedAt:39}]
assert.deepEqual(sellerScopes('alice',links),[{projectId,sellerId}])
assert.deepEqual(sellerScopes('operator',links),[])
assert.deepEqual(sellerScopes('alice',[...links,{...link,owner:'other'}]),[])
assert.throws(()=>sellerScopes('',links))
const draft=createMarketplaceBook(createMarketplacePlan({projectId,paymentId:'payment_one',network:'base',asset:'USDC',amount:'100',allocations:[
 {id:'share_a',sellerId,role:'seller',amount:'95',settlement:'wallet_usdc',beneficiaryId:'wallet_a'},
 {id:'fee',sellerId,role:'platform',amount:'5',settlement:'wallet_usdc',beneficiaryId:'wallet_b'}]}))
const seller={role:'seller',sellerId},platform={role:'platform'}
const read=(book,scope=seller)=>earningsByAsset([book],projectId,scope)
assert.deepEqual(read(draft),[])
const funded=applyMarketplaceCommand(draft,projectId,'fund',{type:'fund',asset:'USDC',network:'base',amountUnits:'100000000',evidenceId:'verified_tx'})
assert.equal(read(funded)[0].units.pending,'95000000')
assert.equal(read(funded)[0].units.available,'0')
const ready=applyMarketplaceCommand(funded,projectId,'release',{type:'release_batch',authorization:{credentialId:'cred',businessReference:'delivered'},releases:[{allocationId:'share_a',amountUnits:'95000000'},{allocationId:'fee',amountUnits:'5000000'}]})
assert.equal(read(ready)[0].units.available,'95000000')
assert.equal(read(ready,platform)[0].units.available,'5000000')
assert.deepEqual(read(ready,{...seller,sellerId:'other'}),[])
assert.deepEqual(earningsByAsset([ready],'project_b',seller),[])
assert.equal(marketplacePortalBalances({books:[ready]},projectId).platformEarnings[0].units.available,'5000000')
assert.deepEqual(read({...ready,collectionStatus:'review_required'}),[])
assert.throws(()=>earningsByAsset([ready,ready],projectId,seller))
const corrupt=structuredClone(ready)
corrupt.balances[0].available='95000001'
assert.throws(()=>read(corrupt))
console.log('PASS identity, revocation, conflicting links, isolated project and role, pending, release, corrupt balance')
const dated={...ready,collectionProof:{evidenceId:ready.fundingEvidence,verifiedAt:1798500000000}}
assert.equal(earningsHistory([ready],projectId,platform),null)
assert.equal(earningsHistory([dated],projectId,platform)[0].units,'5000000')
assert.equal(earningsHistory([dated],projectId,seller)[0].units,'95000000')
assert.deepEqual(earningsHistory([dated],projectId,seller,[ready.plan.paymentId]),[])
assert.deepEqual(earningsHistory([funded],projectId,platform),[])
assert.deepEqual(marketplacePortalBalances({books:[dated]},projectId,'',undefined,[ready.plan.paymentId]).earningEntries,[])
console.log('PASS verified collection time, archived activity and scoped history')
