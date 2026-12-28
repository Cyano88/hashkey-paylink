import test from 'node:test'
import assert from 'node:assert/strict'
import {Interface} from 'ethers'
import {redemptionProof,redemptionBatch,redemptionRouter,positionManager} from '../api/pocket/polymarket-redeem.ts'
import {validCommand} from '../api/pocket/polymarket-order-request.ts'
const wallet='0x'+'3'.repeat(40)
const id=BigInt('0x0182a841e73c997b687819298488c3728f000000000000000000000000000000')
test('redeem only the exact V2 shares, preserving prior approval',()=>{
 for(const index of [0n,1n])for(const approved of [false,true]){
  const batch=redemptionBatch(wallet,String(id+index),'2040817','2','1798447000',approved)
  const calls=batch.message.calls
  assert.equal(calls.length,approved?1:3)
  const call=calls[approved?0:1]
  assert.equal(call.target,redemptionRouter)
  const abi=new Interface(['function redeem(bytes31,uint256,uint256)','function setApprovalForAll(address,bool)'])
  assert.equal(call.data,abi.encodeFunctionData('redeem',['0x'+(id>>8n).toString(16).padStart(62,'0'),index,2040817]))
  if(!approved)for(const i of [0,2]){
   assert.equal(calls[i].target,positionManager)
   assert.equal(calls[i].data,abi.encodeFunctionData('setApprovalForAll',[redemptionRouter,i===0]))
  }
 }
 assert.throws(()=>redemptionBatch(wallet,String(id+2n),'1','2','1798447000',false))
 assert.throws(()=>redemptionBatch(wallet,String(id),'0','2','1798447000',false))
 assert.equal(validCommand({action:'redeem',token:String(id),wallet}),false)
 assert.equal(validCommand({action:'redeem',token:String(id)}),true)
})

test('redemption follows owner to settlement and settlement to burn with matching mint',()=>{
 const settlement='0x'+'4'.repeat(40),zero='0x'+'0'.repeat(40)
 const abi=new Interface(['event TransferSingle(address indexed operator,address indexed from,address indexed to,uint256 id,uint256 value)','event Transfer(address indexed from,address indexed to,uint256 value)'])
 const move=(operator,from,to)=>({address:positionManager,...abi.encodeEventLog('TransferSingle',[operator,from,to,id,2040817])})
 const logs=[move(redemptionRouter,wallet,settlement),{address:'0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB',...abi.encodeEventLog('Transfer',[zero,wallet,2040817])},move(settlement,settlement,zero)]
 const verify=events=>redemptionProof(events,wallet,id,2040817n)
 assert.equal(verify(logs),2040817n)
 for(const i of [0,1,2])assert.equal(verify(logs.filter((_,j)=>j!==i)),undefined)
 assert.equal(verify([...logs.slice(0,2),move(wallet,wallet,zero)]),undefined)
 assert.equal(verify([...logs,logs[1]]),undefined)
})
