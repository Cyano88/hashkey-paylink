import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {stockRequest} from '../ops/pocket-stock-edge/worker.mjs'
import {stockLocationGuard} from '../api/pocket/stock-location.ts'

const env={POCKET_STOCK_EDGE_SECRET:randomBytes(32).toString('hex')}
process.env.POCKET_STOCK_EDGE_SECRET=env.POCKET_STOCK_EDGE_SECRET
const buy='/api/pocket/stocks/base/buy-preview', sell='/api/pocket/stocks/base/sell-preview'
const order='/api/pocket/stocks/base/order', legacy='/api/pocket/xstocks/swap'
async function edge(path,country){
 const req=new Request('https://example.test'+path,{method:'POST',headers:{authorization:'Bearer fixture',
  'cf-ipcountry':'NG','x-pocket-stock-region':'NG','x-pocket-stock-proof':'a'.repeat(64)}})
 Object.defineProperty(req,'cf',{value:{country}})
 return (await stockRequest(req,env)).headers
}
function run(path,headers,action='confirm'){
 let status=200
 const res={setHeader(){},status(s){status=s;return this},json(body){assert.equal(body.executable,false);return status}}
 const kind=path===order||path==='/api/pocket/stocks/base/cash-buy'?'order':path===legacy?'legacy':'quote'
 return stockLocationGuard(kind)({get:k=>headers.get(k),originalUrl:path,method:'POST',body:{action,country:'NG'}},res,()=>204)
}
test('US and territories, North Korea, Iran and Myanmar cannot initiate or approve trades',async()=>{
 for(const country of ['US','PR','AS','GU','MP','UM','VI','KP','IR','MM']){
  for(const path of ['/api/pocket/stocks/base/cash-buy',buy,sell,legacy,order])assert.equal(run(path,await edge(path,country),path===legacy?'quote':'confirm'),403)
  assert.equal(run(order,await edge(order,country),'signed'),403)
 }
})
test('other known countries pass the location check on every trading route',async()=>{
 for(const country of ['NG','KE','UG','TZ','GH','RW','ZA','GB','KR','IE','MY','CA','BR','AU']){
  for(const path of ['/api/pocket/stocks/base/cash-buy',buy,sell,legacy,order])assert.equal(run(path,await edge(path,country)),204,country)
 }
})
test('missing and unreliable location cannot start trades',async()=>{
 for(const country of [undefined,'','XX','T1','ZZ','EU'])assert.equal(run(buy,await edge(buy,country)),503)
 const h=await edge(buy,'US')
 h.set('x-pocket-stock-region','NG')
 assert.equal(run(buy,h),503)
 assert.equal(run(buy,new Headers({'cf-ipcountry':'NG'})),503)
 const valid=await edge(buy,'NG')
 assert.equal(run(sell,valid),503)
 valid.set('authorization','Bearer other')
 assert.equal(run(buy,valid),503)
})
test('unavailable location never blocks cancellation, history checks or legacy verification',()=>{
 for(const action of ['status','cancel','check'])assert.equal(run(order,new Headers(),action),204)
 assert.equal(run(legacy,new Headers(),'verify'),204)
 assert.equal(run('/api/pocket/stocks/base/cash-buy',new Headers(),'status'),204)
})
test('expired location and missing origin secret fail closed',async()=>{
 const now=Date.now
 let h
 try{
  Date.now=()=>now()-31000
  h=await edge(order,'NG')
 }finally{Date.now=now}
 assert.equal(run(order,h),503)
 const fresh=await edge(order,'NG')
 delete process.env.POCKET_STOCK_EDGE_SECRET
 try{assert.equal(run(order,fresh),503)}
 finally{process.env.POCKET_STOCK_EDGE_SECRET=env.POCKET_STOCK_EDGE_SECRET}
})
