// Local checks only. No provider calls, credentials or wallet operations.
const assert=require('node:assert/strict')
const {createGiftHandler}=require('../api/pocket/gifts/handler.ts')
const {stockGiftPins}=require('../api/pocket/gifts/base-pins.ts')
const {startBaseGifts}=require('../api/pocket/gifts/base-startup.ts')
const {scheduledStockGifts}=require('../api/pocket/gifts/base-stock-mobile.ts')
const {activeBaseCodeRoutes}=require('../api/pocket/gifts/index.ts')
const {drainBaseReleases}=require('../api/pocket/gifts/base-stock-releases.ts')
async function run(){
 process.env.POCKET_BASE_STOCK_GIFTS='0'
 assert.equal(await startBaseGifts(stockGiftPins),false)
 assert.equal(scheduledStockGifts(),undefined)
 assert.equal(activeBaseCodeRoutes(),undefined)
 await drainBaseReleases(async()=>assert.fail('Inactive gifts must not acquire a worker lock'))
 assert.equal(stockGiftPins.chainId,8453)
 assert.notEqual(stockGiftPins.direct.address,stockGiftPins.codes.address)
 const deps={service:{},identity:async()=>({userId:'fixture'}),arcGifts:async()=>({})}
 const handler=createGiftHandler(deps)
 const call=async(action,post=false)=>{
  let status=200
  const json=await handler({method:post?'POST':'GET',query:{action},body:{action},headers:{},ip:'127.0.0.1'},
   {setHeader(){},status(n){status=n;return this},json:x=>x})
  return {status,json}
 }
 assert.deepEqual((await call('arc-status')).json,{ok:true,ready:true})
 assert.deepEqual((await call('base-stock-ready')).json,{ok:true,ready:false})
 for(const action of ['base-stock-inbox','base-stock-status','review-base-stock','claim-base-stock','fund-stock-codes','return-stock-code']){
  const result=await call(action,!action.startsWith('base-stock-'))
  assert.ok(result.status>=400&&!result.json.approval,action)
 }
 console.log('PASS stock gifts disabled, no worker or approval, Arc status preserved')
}
run().catch(error=>{console.error(error.name,error.message.slice(0,140));process.exitCode=1})
