// Read-only. No key, real wallet, or transaction broadcast. Each simulated call shares temporary state.
import {createPublicClient,http,parseAbi,encodeFunctionData,erc20Abi,parseEventLogs,numberToHex} from 'viem'
import {polygonPredict as p,polygonCalls} from '../src/pocket/lib/polygonPredict.ts'
import {polygonQuote,polygonSettlement} from '../api/pocket/polymarket-polygon.ts'
import assert from 'node:assert/strict'
const url=process.env.POLYMARKET_RPC_URL
if(!url?.startsWith('https://'))throw Error('Set POLYMARKET_RPC_URL')
const c=createPublicClient({transport:http(url,{timeout:20000,retryCount:0})})
assert.equal(await c.getChainId(),137)
const wallet='0x'+'11'.repeat(20),market='0x'+'22'.repeat(20)
const abi=parseAbi(['function WETH9() view returns (address)','function deposit() payable','function exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)'])
const native=await c.readContract({address:p.router,abi,functionName:'WETH9'})
const fixture=10000n*10n**18n
const amount='5000000'
const q=await polygonQuote(true,amount)
const exit=await polygonQuote(false,q.minimumUnits)
const f={...q,wallet,market,amount},w={...exit,wallet,market,amount:q.minimumUnits}
const call=(from,to,data,value=0n)=>({from,to,data,value:numberToHex(value),gas:'0xf4240'})
const batch=(fund,r)=>polygonCalls(fund,r).map(x=>call(fund?wallet:market,x.target,x.data))
const setup=[
 call(wallet,native,encodeFunctionData({abi,functionName:'deposit'}),fixture),
 call(wallet,native,encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[p.router,fixture]})),
 call(wallet,p.router,encodeFunctionData({abi,functionName:'exactOutputSingle',args:[[native,p.usdc,Number(process.env.FIXTURE_TIER||500),wallet,BigInt(Math.floor(q.expires/1000)),BigInt(amount),fixture,0n]]}))
]
const calls=[...setup,...batch(true,f),...batch(false,w)]
const [b]=await c.request({method:'eth_simulateV1',params:[{blockStateCalls:[{stateOverrides:{[wallet]:{balance:numberToHex(fixture*2n)}},calls}],validation:false},'latest']})
assert.equal(b.calls.length,calls.length)
for(const [i,r] of b.calls.entries()){
 if(r.status!=='0x1')throw Error('Simulation step '+i+' failed: '+r.error?.message+' '+r.returnData?.slice(0,180))
}
for(const [fund,terms,steps] of [[true,f,b.calls.slice(3,8)],[false,w,b.calls.slice(8)]]){
 const logs=steps.flatMap(x=>x.logs)
 // Combine the per-call logs for the receipt parser. Sponsorship and batch execution still require live verification.
 const tx=logs[0].transactionHash
 const receipt={transactionHash:tx,status:'success',logs}
 try{console.log(fund?'fund':'withdraw',polygonSettlement(fund,terms,tx,receipt))}
 catch(e){
  console.log(parseEventLogs({abi:erc20Abi,eventName:'Transfer',logs}).map(x=>[x.address,x.args.from,x.args.to,String(x.args.value)]))
  throw e
 }
}
console.log('read-only simulation block',Number(b.number))
