import {isAddress,isHash,keccak256,parseAbi,zeroAddress} from 'viem'
import {baseStocks} from '../../api/pocket/base-stock-assets.ts'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.ts'

export const guardian='0x681841DbdF4d0a6BBf4790750F17381169EB1072'
const abi=parseAbi([
 ...['reviewer','guardian','verifier','venue','policy','wrapper','ROUTER','MINTER','USDC','TREASURY'].map(k=>'function '+k+'() view returns (address)'),
 'function stopped() view returns (bool)','function listed(address) view returns (bool)',
 'function revoked(bytes32) view returns (bool)','function consumed(bytes32) view returns (bool)'
])
// Trusted server configuration only. Check all three deployed runtimes at one Base block.
export function deploymentChecks(rpc,pins){
 const {wrapper,policy,venue,reviewer,codeHash,policyHash,venueHash}=pins
 const addresses=[wrapper,policy,venue,reviewer,guardian,EVM_PLATFORM_TREASURY]
 const runtimes=[[wrapper,codeHash],[policy,policyHash],[venue,venueHash]]
 const stock=baseStocks.NVDAc.address
 const rules=[
  [wrapper,'verifier',policy],[wrapper,'venue',venue],[wrapper,'listed',true,[stock]],
  [wrapper,'MINTER','0x2222222d7164433c4c09b0b0d809a9b52c04c205'],
  [wrapper,'USDC','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
  [wrapper,'TREASURY',EVM_PLATFORM_TREASURY],
  [venue,'wrapper',wrapper],[venue,'policy',policy],
  [venue,'ROUTER','0x698cb2b6dd822994581fea6ea4fc755d1363a92f'],
  [policy,'reviewer',reviewer],[policy,'guardian',guardian],[policy,'stopped',false]
 ]
 async function verify(id){
  try{
   if(!addresses.every(a=>isAddress(a)&&a!==zeroAddress)||new Set(addresses.map(a=>a.toLowerCase())).size!==addresses.length||
     !runtimes.every(([,hash])=>isHash(hash))||await rpc.getChainId()!==8453)return false
   const blockNumber=await rpc.getBlockNumber({cacheTime:0})
   if(typeof blockNumber!=='bigint'||blockNumber<=0n)return false
   const checks=id?[[policy,'stopped',false],[policy,'revoked',false,[id]],[wrapper,'consumed',false,[id]]]:rules
   const [values,...codes]=await Promise.all([
    rpc.multicall({blockNumber,allowFailure:false,contracts:checks.map(([address,functionName,,args=[]])=>({address,abi,functionName,args}))}),
    ... (id?[]:runtimes.map(([address])=>rpc.getCode({address,blockNumber})))
   ])
   return codes.every((code,i)=>code&&code!=='0x'&&keccak256(code)===runtimes[i][1])&&
    values.length===checks.length&&checks.every(([, ,expected],i)=>typeof expected==='boolean'?values[i]===expected:
      isAddress(values[i])&&values[i].toLowerCase()===expected.toLowerCase())
  }catch{return false}
 }
 return {deploymentReady:()=>verify(),policy:async(id,wallet,symbol)=>symbol==='NVDAc'&&isAddress(wallet)&&wallet!==zeroAddress&&isHash(id)&&verify(id)}
}
