import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {strict as assert} from 'node:assert'
import {createPublicClient,custom,getContractAddress,keccak256,getAddress} from 'viem'
import {base} from 'viem/chains'
import {compileNvidia} from './pocket-nvidia-plan.mjs'
import {deploymentChecks} from '../contracts/stock-lab/deployment.mjs'
const require=createRequire(resolve(process.env.POCKET_LAB_MODULE_ROOT,'.','package.json'))
const data=compileNvidia()
assert.equal(keccak256(data),'0xe191602d6810c30e885a1e92222bdfad075ae45c77cffd96b2543258efd28ac6')
const account='0xaA6EE4589832Fb9FA49c27cB56CBcecf29B847c7'
// In-memory fork-free EVM. Nothing is sent to an external RPC.
const chain=require('ganache').provider({chain:{chainId:8453,hardfork:'shanghai'},wallet:{unlockedAccounts:[account]},logging:{quiet:true}})
try{
 const rpc=createPublicClient({chain:base,transport:custom(chain)})
 const request=(method,...params)=>chain.request({method,params})
 for(const a of ['0x2222222d7164433c4c09b0b0d809a9b52c04c205','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913','0xb20000000000000000000078ee7ce2fe4908108c'])await request('evm_setAccountCode',a,'0x00')
 await request('evm_setAccountBalance',account,'0x10000000000000000')
 await request('evm_setAccountNonce',account,'0x1')
 const hash=await request('eth_sendTransaction',{from:account,data,gas:'0x34f3f6'})
 const receipt=await rpc.getTransactionReceipt({hash})
 assert.equal(receipt.status,'success')
 const wrapper=getAddress(receipt.contractAddress)
 assert.equal(wrapper,getContractAddress({from:account,nonce:1n}))
 const policy=getContractAddress({from:wrapper,nonce:1n}),venue=getContractAddress({from:wrapper,nonce:2n})
 const [codeHash,policyHash,venueHash]=await Promise.all([wrapper,policy,venue].map(async address=>keccak256(await rpc.getCode({address}))))
 assert.equal(codeHash,'0xeacd081d9b4831dd2700d94554baf3338e1ccf149dbae1d9b48db7ed818c3ce4')
 const pins={wrapper,policy,venue,codeHash,policyHash,venueHash,reviewer:'0xE48a08A19Fe2f8014d64A7ca75d6Ea003b5389D9'}
 const local={...rpc,multicall:async({contracts,blockNumber})=>Promise.all(contracts.map(v=>rpc.readContract({...v,blockNumber})))}
 assert(await deploymentChecks(local,pins).deploymentReady())
 console.log(pins)
}finally{await chain.disconnect()}
