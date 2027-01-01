import assert from 'node:assert/strict'
import {rankStocks,stockVolumes} from '../api/pocket/xstocks-volume.ts'
const now = Date.now()
const apple = {id:'apple-xstock',symbol:'aaplx',total_volume:10,last_updated:new Date(now).toISOString()}
const nvda = {...apple,id:'nvidia-xstock',symbol:'nvdax',total_volume:22}
const data = [apple,nvda,apple,null,{...nvda,symbol:'aaplx'},{...apple,id:'unknown'}]
assert.deepEqual(rankStocks(data,now).map(r=>r.symbol),['NVDAx','AAPLx'])
assert.equal(rankStocks([{...apple,total_volume:0},{...apple,total_volume:'5'},{...apple,symbol:'other'},null],now).length,0)
assert.equal(rankStocks(data,now+900000).length,0)
process.env.COINGECKO_PRO_API_KEY='test'
let calls=0
const fake:typeof fetch=async()=>{calls++;return Response.json(data)}
await Promise.all([stockVolumes(fake,now),stockVolumes(fake,now)])
assert.equal((await stockVolumes(fake,now+1000)).length,2)
assert.equal(calls,1)
const fail=async()=>{throw Error('offline')}
assert.equal((await stockVolumes(fail,now+330000)).length,2)
assert.equal((await stockVolumes(fail,now+910000)).length,0)
console.log('PASS identity, sorting, invalid volumes, age, request coalescing, cache and outage')
