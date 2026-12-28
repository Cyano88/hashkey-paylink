import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {paymentPageQuery} from '../api/developer-payments.ts'
import {activityQuery} from '../api/developer-activity-store.ts'
import {paymentStatus} from '../api/developer-payment-status.ts'
import {teamIndex} from '../api/developer-team.ts'
import {retiredProductBoundary} from '../api/product-retirement.ts'
import {CHECKOUT_PRODUCTS,isSelectableDeveloperProduct} from '../src/lib/developerProducts.ts'
import {productionCapabilities} from '../src/lib/developerAccess.ts'
import {developerCapabilities} from '../src/lib/developerCapabilities.ts'
import {readVerifiedFundingActivityRecords} from '../api/legacy-funding-history.ts'
const input={projectId:'dev_test123456',environment:'live',throughSequence:'123'}
for(const query of [paymentPageQuery,activityQuery]){
 const result=query(input)
 assert.equal(result.values[5],'123')
 assert.match(result.text,/\$6::bigint/)
 for(const options of [{throughSequence:undefined},{recordId:'chk_test123456'}]){
  const detail=query({...input,...options})
  assert.equal(detail.values.length,5)
  assert.doesNotMatch(detail.text,/\$6/)
 }
}
assert.equal(paymentStatus({product:'checkout',events:[]},{settlement:{provider:'paycrest'},payout:{status:'settled'}}).note,'Bank payout delivered.')
const user={userId:'user',email:'user@example.test'}
const app={ownerId:'user',name:'Merchant',id:input.projectId}
assert.equal(teamIndex({projects:{active:app,paused:{...app,id:'second',businessPausedAt:'2026-12-28'}}},user).length,1)
assert.deepEqual(CHECKOUT_PRODUCTS.flatMap(g=>g.options.map(o=>o.capability)),['hosted_checkout','marketplace_payments'])
assert.equal(isSelectableDeveloperProduct('polymarket_funding'),false)
assert.deepEqual(productionCapabilities({capabilities:['hosted_checkout','polymarket_funding']}),['hosted_checkout'])
assert(!developerCapabilities().products.some(p=>p.id==='polymarket_funding'))
const route=(path,method='POST')=>retiredProductBoundary({path,method},{setHeader(){},status(n){return {json:()=>n}}},()=>200)
for(const path of ['/api/v2/funding/polymarket/checkouts','/api/v2/agreements','/api/v2/trade-agreements','/api/v2/xstocks-agreements','/api/v2/wallets/swap-sessions'])assert.equal(route(path+'/'),410)
for(const path of ['/api/pocket/polymarket-funding','/api/v2/checkouts','/api/v2/trade-agreements/participant','/api/v2/xstocks-agreements/participant'])assert.equal(route(path),200)
assert.equal(route('/api/v2/trade-agreements','GET'),200)
assert.equal(typeof readVerifiedFundingActivityRecords,'function')
assert.doesNotMatch(readFileSync('server.ts','utf8'),/polymarketFundingCheckoutsHandler|future-integrations/)
console.log('PASS scoped dashboard archive, receipt lookup, settlement status, product boundaries and Personal Predict isolation')
