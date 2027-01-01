import test from 'node:test'
import assert from 'node:assert/strict'
import {decodeAbiParameters,parseAbiParameters,decodeFunctionData,padHex,slice,hexToNumber,size,stringToHex,zeroAddress} from 'viem'
import {earnDepositSpec,executor} from '../api/pocket/base-earn-direct.ts'
import {vaults,abi,usdc} from '../api/pocket/base-earn-plan.ts'
const wallet='0x1111111111111111111111111111111111111111',salt='0x'+'01'.repeat(32)
for(const [vault,target] of Object.entries(vaults))test('direct Base Earn encoding: '+vault,()=>{
 const s=earnDepositSpec(vault,wallet,1000000n,salt)
 assert.equal(s.destinationToken,padHex(usdc))
 assert.equal(s.sourceDomain,6)
 assert.equal(s.destinationDomain,6)
 assert.equal(s.value,'1000000')
 assert.equal(s.sourceSigner,padHex(wallet))
 assert.equal(s.destinationCaller,padHex(executor))
 assert.equal(s.destinationRecipient,padHex(executor))
 const h=s.hookData
 assert.equal(slice(h,0,24),stringToHex('circle-generic-executor',{size:24}))
 assert.equal(hexToNumber(slice(h,24,28)),1)
 assert.equal(hexToNumber(slice(h,28,32)),size(h)-32)
 const [version,recovery,handler,data]=decodeAbiParameters(parseAbiParameters('uint8,bytes32,address,bytes'),slice(h,32))
 assert.equal(version,1)
 assert.equal(recovery,padHex(wallet))
 assert.equal(handler.toLowerCase(),'0x16529813203f77e036576666336554a1210dce4d')
 const [contract,approval,call,patch]=decodeAbiParameters(parseAbiParameters('address,address,bytes,uint256[]'),data)
 assert.equal(contract.toLowerCase(),target)
 assert.equal(approval,contract)
 assert.deepEqual(patch,[4n])
 assert.deepEqual(decodeFunctionData({abi,data:call}),{functionName:'deposit',args:[0n,wallet]})
})
test('reject invalid direct deposit parameters',()=>{
 for(const args of [['unknown',wallet,1n,salt],['spark',zeroAddress,1n,salt],['spark',wallet,0n,salt],['spark',wallet,1n,'0x']])assert.throws(()=>earnDepositSpec(...args))
})
