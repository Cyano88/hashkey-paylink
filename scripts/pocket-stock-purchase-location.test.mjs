import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import worker from '../ops/pocket-stock-edge/location-test.mjs'
import {stockPurchaseLocation} from '../api/pocket/stock-purchase-location.ts'

const path='/api/pocket/stocks/base/cash-buy',auth='Bearer fixture',ip='192.0.2.1'
const secret=randomBytes(32).toString('hex')
process.env.POCKET_STOCK_LOCATION_V1=secret
const origin='https://app.hashpaylink.com'
const review={action:'review',symbol:'NVDAc',inputUnits:'6000000'}
const confirm={action:'confirm',orderId:'fixture',signature:'0x01',userToken:'sensitive'}
async function sign(digest,country='NG',key=secret,source=origin){
 const request=new Request('https://test.invalid/v1/location',{method:'POST',body:digest,
  headers:{origin:source,'cf-connecting-ip':ip,'content-length':'64','cf-ipcountry':'NG'}})
 request.cf={country}
 return worker.fetch(request,{POCKET_STOCK_LOCATION_V1:key})
}
async function issue(order,country,url=path){
 const nonce=randomBytes(16).toString('hex')
 const digest=createHash('sha256').update(JSON.stringify(['pocket-stock-location-v1','POST',url,nonce,auth,'pin',order])).digest('hex')
 const reply=await sign(digest,country)
 assert.equal(reply.headers.get('access-control-allow-origin'),origin)
 return {...order,locationProof:{nonce,...await reply.json()}}
}
const seen=new Set()
async function check(body,overrides={},consume=async d=>{if(seen.has(d))return false;seen.add(d);return true},route="buy"){
 const req={body,ip,method:'POST',originalUrl:path,get:k=>k==='authorization'?auth:'pin',...overrides}
 const res={setHeader(){},status(code){return {json:()=>code}}}
 return stockPurchaseLocation(consume,route)(req,res,()=>{assert.equal(req.body.locationProof,undefined);return 204})
}
test('review and confirmation pass exactly once under concurrent replay',async()=>{
 for(const order of [review,confirm]){
  const payload=await issue(order)
  assert.deepEqual(await Promise.all([check(payload),check(payload)]),[204,503])
 }
})
test('binds order, credential, device network, approval and signature',async()=>{
 const payload=await issue(confirm),p=payload.locationProof
 for(const changed of [{orderId:'different'},{signature:'0x02'},{userToken:'other'},{action:'review'},
   {locationProof:{...p,country:'GB'}},{locationProof:{...p,signature:'0'.repeat(64)}}])
  assert.equal(await check({...payload,...changed}),503)
 for(const change of [{ip:'192.0.2.2'},{get:()=> 'Bearer different'},{get:k=>k==='authorization'?auth:'other'},{originalUrl:path+'?a'}])
  assert.equal(await check(payload,change),503)
 assert.equal(await check({...await issue(review),inputUnits:'1'}),503)
 assert.equal(await check(payload,{},async()=>{throw Error()}),503)
})
test('rejects stale and future signed proofs',async t=>{
 const payload=await issue(review)
 const now=payload.locationProof.issuedAt
 t.mock.method(Date,'now',()=>now+31000)
 assert.equal(await check(payload),503)
 Date.now.mock.mockImplementation(()=>now-6000)
 assert.equal(await check(payload),503)
})
test('region is edge determined, status remains reachable',async()=>{
 assert.equal(await check(await issue(review,'US')),403)
 assert.equal(await check({action:'status',orderId:'id'}),204)
 assert.equal(await check({action:'status',orderId:'id',signature:'bad'}),503)
 assert.equal(await check(review),503)
 for(const [region,key,source,status] of [['XX',secret,origin,503],['NG','',origin,503],['NG',secret,'https://invalid.test',403]])
  assert.equal((await sign('a'.repeat(64),region,key,source)).status,status)
})
test('only trust the immediate client behind a verified edge proxy',async()=>{
 const peer='172.64.12.1'
 const via=(ipHeader,forwarded,remote=peer)=>({ip:remote,get:k=>({
  authorization:auth,'x-pocket-payment-approval':'pin','x-forwarded-for':forwarded,'cf-connecting-ip':ipHeader
 })[k]})
 const signed=await issue(review)
 assert.equal(await check(signed,via(ip,ip+', '+peer,'192.0.2.17')),503)
 assert.equal(await check(signed,via(ip,ip+', 192.0.2.17, '+peer)),503)
 assert.equal(await check(signed,via(ip,ip+', '+peer)),204)
})

test('sale proof binds each route and stage, recovery does not require a new trade',async()=>{
 const sell='/api/pocket/stocks/base/sell-preview',order='/api/pocket/stocks/base/order'
 const body={symbol:'NVDAc',inputUnits:'123',userToken:'fixture'}
 for(const [url,route,payload] of [[sell,'sell',body],[order,'order',confirm],[order,'order',{...confirm,action:'signed'}]]){
  const signed=await issue(payload,'NG',url)
  const run=(p)=>check(p,{originalUrl:url},undefined,route)
  assert.equal(await run(await issue(payload,'NG',path)),503)
  assert.equal(await run(await issue(payload,'US',url)),403)
  assert.equal(await run(signed),204)
  assert.equal(await run(signed),503)
 }
 for(const action of ['check','cancel','status'])assert.equal(await check({action,orderId:'abc'},{originalUrl:order},undefined,'order'),204)
})
