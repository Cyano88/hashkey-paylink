import test from 'node:test'
import assert from 'node:assert/strict'
import {encodeFunctionData,decodeFunctionData,parseAbi} from 'viem'
import {okxStockFallback,okxStockBatch} from '../api/pocket/base-stock-okx.ts'
import {baseStocks} from '../api/pocket/base-stock-assets.ts'
import {stockRoute} from '../api/pocket/base-stock-direct-sale.ts'
const wallet='0x'+'1'.repeat(40),spender='0x57df6092665eb6058de53939612413ff4b09114e',router='0x67d03631fe51b741c0c00c4e16eb662ac84381df'
const abi=parseAbi(['function dagSwapTo(uint256,address,(uint256,address,uint256,uint256,uint256),(address[],address[],uint256[],bytes[],uint256)[])','function approve(address,uint256)','function executeBatch((address target,uint256 value,bytes data)[] calls)','function transfer(address,uint256)'])
const decode=data=>decodeFunctionData({abi,data}).args
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const stock=baseStocks.INTCc.address
const word=n=>n.toString(16).padStart(64,'0')
for(const buy of [true,false])test('OKX '+(buy?'buy':'sell')+' bounds, reviewed expiry, allowance, and tamper rejection',async()=>{
 const i={wallet,amount:1000000n,fee:buy?3000n:0n,buy,symbol:'INTCc'}
 const from=buy?usdc:stock,to=buy?stock:usdc,net=i.amount-i.fee
 const end=BigInt(Math.floor(Date.now()/1000)+3600)
 const base=[BigInt(from),to,net,99500n,end]
 const tail=word((0x777777771111800000000000n<<160n)+100000n)+word((0x777777771111n<<208n)+(100n<<160n)+BigInt(wallet))
 const swap=(b=base,w=wallet,t=tail)=>encodeFunctionData({abi,functionName:'dagSwapTo',args:[1n,w,b,[[[spender],[router],[0n],['0x'],BigInt(from)]]]})+t
 const payload={routerResult:{chainIndex:'8453',fromToken:{tokenContractAddress:from},toToken:{tokenContractAddress:to},fromTokenAmount:String(net),toTokenAmount:'100000'},tx:{from:wallet,to:router,value:'0',data:swap()}}
 const read=async(path,args)=>{assert.equal(path,'swap');assert.equal(args.amount,String(net));assert.equal(args.swapReceiverAddress,wallet);return payload}
 const route=await okxStockFallback(i,99600n,read)
 const protectedRoute=await okxStockFallback(i,99600n,read,99800n)
 assert.equal(decode(decode(protectedRoute.callData)[0][2].data)[2][3],99800n)
 for(const [floor,expected] of [[99800n,99800n],[100001n,99600n],[1n,99600n]]){
   const direct=await stockRoute(wallet,i.amount,buy,i.symbol,99600n,{out:100000n,tick:10,venue:'aero'},floor)
   assert.equal(direct.minimum,expected)
   assert.equal((await okxStockFallback(i,99600n,read,floor)).minimum,expected)
 }
 const [calls]=decode(route.callData)
 assert.equal(calls.length,buy?5:4)
 assert.equal(calls[2].target.toLowerCase(),router)
 assert.equal(calls[2].data.endsWith(tail),true)
 const [,recipient,[,,amount,min,expires]]=decode(calls[2].data)
 assert.equal(recipient,wallet);assert.equal(amount,net);assert.equal(min,99600n)
 assert.equal(expires,BigInt(route.deadline));assert.ok(expires<end)
 for(const k of [0,1,3]){
  const [who,qty]=decode(calls[k].data)
  assert.equal(who.toLowerCase(),spender);assert.equal(qty,k===1?net:0n);assert.equal(calls[k].target.toLowerCase(),from)
 }
 if(buy)assert.equal(decode(calls[4].data)[1],3000n)
 assert.equal(await okxStockFallback(i,100001n,read),null)
 for(const bad of [swap(base,router),swap(base,wallet,'ff'),swap(base,wallet,tail+'00'),swap(base,wallet,tail.slice(0,64)+word((0x777777771111n<<208n)+(101n<<160n)+1n)),swap([0n,...base.slice(1)]),swap([base[0],from,...base.slice(2)]),swap([base[0],to,net+1n,99500n,end]),swap([base[0],to,net,1n,end]),swap([base[0],to,net,99500n,1n])]){
  assert.throws(()=>okxStockBatch(i,bad,100000n,99600n,route.deadline))
 }
 for(const change of [{to:wallet},{from:router},{value:'1'}])await assert.rejects(okxStockFallback(i,99600n,async()=>({...payload,tx:{...payload.tx,...change}})))
})
test('healthy direct route remains preferred',async()=>{
 const result=await stockRoute(wallet,1000000n,true,'NVDAc',99000n,{out:100000n,tick:10,venue:'aero'})
 assert.equal(result.details.venue,'aero')
})