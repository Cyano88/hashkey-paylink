import {test} from 'node:test'
import assert from 'node:assert/strict'
import {baseStockPortfolio} from '../api/pocket/base-stock-portfolio.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'
import {baseStockFeed} from '../api/pocket/base-stock-prices.ts'
import {run} from '../api/pocket/base-earn.ts'
import {vaults} from '../api/pocket/base-earn-plan.ts'
const wallet='0x'+'1'.repeat(40)
const link=async()=>({privyUserId:'me',chain:'base',purpose:'payment',circleBlockchain:'BASE',circleWalletId:'w',circleWalletAddress:wallet})
const asset={symbol:'NVDAc',...baseStocks.NVDAc}
test('Home and portfolio value the same stock without journal work on Home',async()=>{
 let journals=0
 const deps={link,holdings:async(_,summary)=>[{asset,decimals:8,units:50000000n,shares:summary?undefined:51000000n}],
  prices:async held=>{assert.deepEqual(held,[asset.address]);return {live:{},display:{[asset.address]:{usd:140}}}},
  actions:async()=>{journals++;return []}}
 const home=await baseStockPortfolio('me',deps,true)
 assert.equal(journals,0)
 assert.deepEqual(home,{state:'ready',positions:[{symbol:'NVDAc',usd:70}],valueUsd:70})
 const full=await baseStockPortfolio('me',deps)
 assert.equal(full.valueUsd,home.valueUsd);assert.equal(full.positions[0].shares,'0.51');assert.equal(journals,1)
 await assert.rejects(baseStockPortfolio('other',deps,true))
 await assert.rejects(baseStockPortfolio('me',{...deps,prices:async()=>({display:{}})},true))
 assert.deepEqual(await baseStockPortfolio('me',{...deps,holdings:async()=>[]},true),{state:'empty'})
})
test('one batch for one holding, shared with discovery',async()=>{
 let requests=0
 const feed=baseStockFeed(async()=>{requests++;return Response.json({data:{type:'simple_token_price',attributes:{token_prices:{}}}})})
 await feed('mock',[asset.address]);assert.equal(requests,1)
 await feed('mock',[asset.address]);assert.equal(requests,1)
 await feed('mock');assert.equal(requests,Math.ceil(Object.keys(baseStocks).length/80))
})
test('Earn overview skips database initialization, history and listings on Home',async()=>{
 const calls=[]
 const deps={readCircleLink:link,rpc:{getChainId:async()=>8453,getBlockNumber:async()=>33n,
  readContract:async({blockNumber,address,functionName,args})=>{
   assert.equal(blockNumber,33n);calls.push(functionName)
   if(functionName==='balanceOf'){assert.deepEqual(args,[wallet]);return address===vaults.gauntlet?5n:0n}
   assert.equal(functionName,'previewRedeem');assert.deepEqual(args,[5n]);return 7n
  }}}
 const body={action:'overview',view:'balance'}
 const result=await run('me',body,deps)
 assert.equal(result.wallet,wallet);assert.equal(result.items.length,Object.keys(vaults).length)
 assert.equal(result.items.find(i=>i.vault==='gauntlet').units,'7')
 assert.equal(calls.length,result.items.length+1)
 await assert.rejects(run('other',body,deps))
 deps.rpc.getChainId=async()=>1
 await assert.rejects(run('me',body,deps))
})