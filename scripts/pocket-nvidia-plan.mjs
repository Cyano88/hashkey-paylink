import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {createPublicClient,http,formatEther,getContractAddress,isAddress,keccak256,size,} from 'viem'
import {base} from 'viem/chains'
import {publicActionsL2} from 'viem/op-stack'
import {pathToFileURL} from 'node:url'
export function compileNvidia(){
 const require=createRequire(resolve(process.env.POCKET_LAB_MODULE_ROOT??'.','package.json'))
 const solc=require('solc')
 assert.match(solc.version(),/^0\.8\.26\+/)
 assert.equal(require('@openzeppelin/contracts/package.json').version,'5.2.0')
 const sources={}
 for(const file of ['PocketStockCash.sol','StockSlipstream.sol','SignedStockCash.sol','PocketNvidia.sol'])
   sources[file]={content:readFileSync(new URL('../contracts/stock-lab/'+file,import.meta.url),'utf8')}
 const input={language:'Solidity',sources,settings:{viaIR:true,optimizer:{enabled:true,runs:200},evmVersion:'shanghai',
  outputSelection:{'*':{'*':['abi','evm.bytecode.object','evm.deployedBytecode.object']}}}}
 const compiled=JSON.parse(solc.compile(JSON.stringify(input),{import:path=>path.startsWith('@openzeppelin/contracts/')&&!path.includes('..')?
  {contents:readFileSync(require.resolve(path),'utf8')}:{error:'Unexpected import'}}))
 const errors=compiled.errors?.filter(e=>e.severity==='error')??[]
 assert.equal(errors.length,0,errors[0]?.formattedMessage)
 const contract=compiled.contracts['PocketNvidia.sol'].PocketNvidia
 const data='0x'+contract.evm.bytecode.object
 assert(size(data)>0&&size(data)<=49152&&contract.evm.deployedBytecode.object.length<=49152)
 return data
}

export async function plan(account,data=compileNvidia()){
 assert(isAddress(account))
 const c=createPublicClient({chain:base,transport:http('https://mainnet.base.org',{timeout:15000,retryCount:1})}).extend(publicActionsL2())
 assert.equal(await c.getChainId(),8453)
 const [nonce,pending,balance,code,gas,price,block]=await Promise.all([
  c.getTransactionCount({address:account}),c.getTransactionCount({address:account,blockTag:'pending'}),
  c.getBalance({address:account}),c.getCode({address:account}),c.estimateGas({account,data,value:0n}),
  c.getGasPrice(),c.getBlockNumber()])
 assert.equal(nonce,pending,'Wait for pending transactions')
 assert(!code||code==='0x')
 const wrapper=getContractAddress({from:account,nonce:BigInt(nonce)})
 const policy=getContractAddress({from:wrapper,nonce:1n})
 const venue=getContractAddress({from:wrapper,nonce:2n})
 const gasLimit=gas*12n/10n
 const maxFeePerGas=price*2n
 const tx={account,chainId:8453,nonce,gas:gasLimit,maxFeePerGas,maxPriorityFeePerGas:price/10n,type:'eip1559',value:0n,data}
 const [l1,runtime]=await Promise.all([c.estimateL1Fee(tx),c.call({account,data,value:0n})])
 assert(runtime.data&&size(runtime.data)>0)
 const cost=gas*price+l1
 const budget=gasLimit*maxFeePerGas+2n*l1
 return {block:String(block),account,nonce,wrapper,policy,venue,initHash:keccak256(data),runtimeHash:keccak256(runtime.data),
  bytes:size(data),gas:String(gas),gasLimit:String(gasLimit),price:String(price),l1:formatEther(l1),
  balance:formatEther(balance),estimate:formatEther(cost),budget:formatEther(budget),funded:balance>=budget}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 console.log(await plan(process.argv[2]))
