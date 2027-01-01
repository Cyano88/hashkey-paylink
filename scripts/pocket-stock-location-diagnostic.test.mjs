import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../ops/pocket-stock-edge/location-test.mjs'
import {stockLocation} from '../api/pocket/stock-location.ts'

test('diagnostic matches the server for all two-letter inputs and ignores supplied country headers',async()=>{
 const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ'
 const req=new Request('https://test.invalid/',{headers:{'x-pocket-stock-region':'US','cf-ipcountry':'CA'}})
 for(const a of letters)for(const b of letters){
  const country=a+b,location=stockLocation(country)
  req.cf={country}
  const response=await worker.fetch(req)
  assert.equal(response.status,location==='unknown'?503:200)
  assert.equal(response.headers.get('cache-control'),'private, no-store')
  assert.deepEqual(await response.json(),location==='unknown'?{testOnly:true,location}:{testOnly:true,country,location})
 }
})
test('diagnostic rejects credentials, unsupported methods and caller location input',async()=>{
 for(const [path,options,status] of [['/',{},503],['/',{method:'POST'},405],['/other',{},404],
  ['/?country=NG',{},400],['/',{headers:{authorization:'fixture'}},400],['/',{headers:{cookie:'fixture'}},400]]){
  const response=await worker.fetch(new Request('https://test.invalid'+path,options))
  assert.equal(response.status,status)
  assert.equal((await response.json()).testOnly,true)
 }
})
