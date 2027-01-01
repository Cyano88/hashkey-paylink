import assert from 'node:assert/strict'
import {createSendDisplayPrice} from '../api/pocket/send-display-price.ts'
let calls=0,t=100000
const routes={BNB:'bsc',ETH:'base',SOL:'solana',EURC:'base',OKB:'xlayer'}
const handler=createSendDisplayPrice(async(n,s)=>{
 assert.equal(n,routes[s]);calls++
 return {assetPrice:{scaled8:48100000000n,observedAt:t}}
},()=>t)
const query=s=>handler({query:{symbol:s}},{setHeader(){},status(n){this.code=n;return this},json(x){return this.code??x}})
for(const s of Object.keys(routes)){
 const pair=await Promise.all([query(s),query(s)])
 assert.deepEqual(pair,[{symbol:s,usd:481,observedAt:t},{symbol:s,usd:481,observedAt:t}])
}
assert.equal(calls,5)
assert.equal(await query('__proto__'),400)
assert.equal(await query('USDC'),400)
t+=26000;await query('BNB');assert.equal(calls,6)
console.log('PASS display price routing, request coalescing, cache expiry, unknown assets')
