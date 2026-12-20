import {test} from 'node:test'
import assert from 'node:assert/strict'
import {coinbaseStockUnits,coinbaseHoldings,stockRatios} from '../api/pocket/coinbase-stock-holdings.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'
const address=baseStocks.NVDAc.address,wallet='0x'+'1'.repeat(40)
const token={network:'base',symbol:'NVDAc',contractAddress:address}
const stock={token,amount:{amount:'100000000',decimals:8}}
const sign=async path=>{assert.equal(path,'/platform/v2/data/evm/token-balances/base/'+wallet);return 'fixture'}
test('Base balances page through by contract and ignore impostors and wallet USDC',async()=>{
 let count=0
 const read=async(url,o)=>{
  const u=new URL(url)
  assert.equal(u.origin,'https://api.cdp.coinbase.com')
  assert.equal(o.redirect,'error')
  assert.equal(o.headers.Authorization,'Bearer fixture')
  if(!count++)return Response.json({balances:[{token:{...token,contractAddress:wallet}},{token:{...token,contractAddress:'0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'}}],nextPageToken:'a/+=b'})
  assert.equal(u.searchParams.get('pageToken'),'a/+=b')
  return Response.json({balances:[stock]})
 }
 const rows=await coinbaseHoldings(wallet,w=>coinbaseStockUnits(w,read,sign),async()=>new Map([[address,1000537939576369400n]]))
 assert.equal(rows.length,1);assert.equal(rows[0].asset.symbol,'NVDAc')
 assert.equal(rows[0].units,100000000n);assert.equal(rows[0].shares,100053793n)
})
test('reject incomplete and invalid responses instead of returning empty or calling RPC',async()=>{
 for(const data of [{}, {balances:[stock,stock]}, {balances:[{token:{...token,network:'ethereum'}}]}, {balances:[{token,amount:{amount:'1.1',decimals:8}}]}, {balances:[{token,amount:{amount:'1',decimals:18}}]}, {balances:[],nextPageToken:'loop'}]){
  await assert.rejects(coinbaseStockUnits(wallet,async()=>Response.json(data),sign))
 }
 let calls=0
 await assert.rejects(coinbaseStockUnits(wallet,async()=>++calls===1?Response.json({balances:[stock],nextPageToken:'2'}):new Response(null,{status:429}),sign))
 assert.equal(calls,2)
})
test('empty wallet needs no second API and missing ratio never turns into 1:1',async()=>{
 let lookups=0; const missing=async()=>{lookups++;throw Error()}
 assert.deepEqual(await coinbaseHoldings(wallet,async()=>new Map(),missing),[])
 assert.equal(lookups,0)
 const result=await coinbaseHoldings(wallet,async()=>new Map([[address,1n]]),missing)
 assert.equal(result[0].shares,undefined);assert.equal(result[0].units,1n)
})
test('ratios only use known assets and never send credentials to public API',async()=>{
 const map=await stockRatios(async(url,opts)=>{
  assert.equal(opts.headers,undefined)
  return Response.json({tokens:[{contract_address:address,decimals:8,multiplier:1.25},{contract_address:wallet,decimals:8,multiplier:1}]})
 })
 assert.deepEqual([...map],[[address,1250000000000000000n]])
})
