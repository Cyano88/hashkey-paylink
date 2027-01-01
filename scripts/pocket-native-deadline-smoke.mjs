import assert from 'node:assert/strict'
import {createNativeBalanceReader} from '../api/pocket/native-balances.ts'
let resolveSlow
const slow=new Promise(r=>{resolveSlow=r})
const reads=[],lookups=[]
const link=async key=>{
 const chain=key.includes('base')?'base':key.includes('solana')?'solana':'unexpected'
 if(chain==='unexpected')return null
 lookups.push(chain)
 return {chain,privyUserId:'owner',circleWalletId:chain,circleWalletAddress:chain,updatedAt:1}
}
const reader=createNativeBalanceReader(async l=>{reads.push(l.chain);return l.chain==='base'?0:slow},async()=>{throw Error('test prices offline')},Date.now,30)
const [a,b]=await Promise.all([reader('owner',link),reader('owner',link)])
assert.deepEqual(reads.sort(),['base','solana'])
assert(!lookups.includes('unexpected'))
for(const result of [a,b]){
 assert.equal(result[1].valueUsd,0)
 assert.equal(result[4].quantity,null)
 assert.equal(result[4].status,'error')
}
resolveSlow(2)
await new Promise(resolve=>setImmediate(resolve))
assert.equal((await reader('owner',link))[4].quantity,2)
assert.equal(reads.length,2)
let failures=0
const failed=createNativeBalanceReader(async()=>{failures++;throw Error('test')},async()=>{throw Error('offline')})
await failed('owner',link)
await failed('owner',link)
assert.equal(failures,2)
console.log('PASS absent links skipped, stalled read isolated, no parallel duplicates, late result reused, failure cooldown')

