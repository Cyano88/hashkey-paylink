import {concatHex,encodeAbiParameters,encodeFunctionData,getAddress,padHex,parseAbiParameters,size,stringToHex,toHex,zeroAddress,isAddress} from 'viem'
import {abi,usdc,vaults,type Vault} from './base-earn-plan.js'

export const executor='0xfa7be2f04f3ad4ca969260729c6d45b5625984a7'
const handler='0x16529813203f77e036576666336554a1210dce4d'
type Hex=`0x${string}`
const word=(v:Hex)=>padHex(v,{size:32})
// Circle Gateway DepositForHandler replaces the first ABI argument at byte 4.
// Vault shares and any recovery must go to the same linked Base wallet.
export function earnDepositSpec(vault:Vault,wallet:Hex,units:bigint,salt:Hex,source:Hex=wallet,chain:'base'|'arc'='base'){
 if(!Object.hasOwn(vaults,vault)||!isAddress(source)||getAddress(source)===zeroAddress||!isAddress(wallet)||getAddress(wallet)===zeroAddress||units<=0n||units>999999999999999n||!/^0x[0-9a-f]{64}$/i.test(salt))throw Error('Invalid Earn deposit')
 const target=vaults[vault]
 const call=encodeFunctionData({abi,functionName:'deposit',args:[0n,wallet]})
 const args=encodeAbiParameters(parseAbiParameters('address,address,bytes,uint256[]'),[target,target,call,[4n]])
 const payload=encodeAbiParameters(parseAbiParameters('uint8,bytes32,address,bytes'),[1,word(wallet),handler,args])
 const hookData=concatHex([stringToHex('circle-generic-executor',{size:24}),toHex(1,{size:4}),toHex(size(payload),{size:4}),payload])
 return {version:1,sourceDomain:chain==='base'?6:26,destinationDomain:6,
  sourceContract:word('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
  destinationContract:word('0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
  sourceToken:word(chain==='base'?usdc:'0x3600000000000000000000000000000000000000'),destinationToken:word(usdc),sourceDepositor:word(source),sourceSigner:word(source),
  destinationCaller:word(executor),destinationRecipient:word(executor),value:String(units),salt,hookData}
}
import {encodePacked,keccak256,parseEventLogs,parseUnits,hashTypedData,parseAbiItem} from 'viem'
import {check} from './base-earn-plan.js'
import {randomBytes} from 'node:crypto'
import {gatewayHoldings} from './gateway-unified.js'

type Spec=ReturnType<typeof earnDepositSpec>
export function directHash(s:Spec){
 return keccak256(encodePacked(['bytes4','uint32','uint32','uint32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','bytes32','uint256','bytes32','uint32','bytes'],
 ['0xca85def7',1,s.sourceDomain,6,s.sourceContract,s.destinationContract,s.sourceToken,s.destinationToken,s.sourceDepositor,s.destinationRecipient,s.sourceSigner,s.destinationCaller,BigInt(s.value),s.salt,size(s.hookData),s.hookData]))
}
const fields=(type:string,...names:string[])=>names.map(name=>({name,type}))
export function directTyped(spec:Spec,maxFee:string,maxBlockHeight:string){
 const data={domain:{name:'GatewayWallet',version:'1'},primaryType:'BurnIntent' as const,
 message:{maxFee,maxBlockHeight,spec},types:{
 EIP712Domain:fields('string','name','version'),
 BurnIntent:[...fields('uint256','maxBlockHeight','maxFee'),...fields('TransferSpec','spec')],
 TransferSpec:[...fields('uint32','version','sourceDomain','destinationDomain'),...fields('bytes32','sourceContract','destinationContract','sourceToken','destinationToken','sourceDepositor','destinationRecipient','sourceSigner','destinationCaller'),...fields('uint256','value'),...fields('bytes32','salt'),...fields('bytes','hookData')]}}
 return {data,digest:hashTypedData(data as Parameters<typeof hashTypedData>[0])}
}
export async function estimateDirect(spec:Spec|ReturnType<typeof solanaEarnSpec>,request=fetch){
 const response=await request('https://gateway-api.circle.com/v1/estimate?enableForwarder=true',{method:'POST',redirect:'error',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify([{spec}]),signal:AbortSignal.timeout(8000)})
 check(response.ok)
 const data=await response.json()
 const b=data.body?.[0]?.burnIntent,fees=data.fees
 check(data.body?.length===1&&fees?.token==='USDC'&&fees.perIntent?.length===1&&fees.perIntent[0].transferSpecHash===(spec.sourceDomain===5?transferHash(spec):directHash(spec as Spec))&&fees.perIntent[0].domain===spec.sourceDomain)
 check(typeof b?.maxFee==='string'&&/^[1-9]\d{0,14}$/.test(b.maxFee)&&typeof b.maxBlockHeight==='string'&&/^[1-9]\d{0,29}$/.test(b.maxBlockHeight))
 check(typeof fees.total==='string'&&/^\d+(\.\d{1,6})?$/.test(fees.total))
 const cost=parseUnits(fees.total,6)
 check(cost>0n&&cost<=BigInt(b.maxFee))
 return {cost,limit:BigInt(b.maxFee),height:String(b.maxBlockHeight)}
}
export type DirectSource={chain:'base'|'arc';address:Hex;walletId:string}
export async function directQuote(vault:Vault,wallet:Hex,gross:string,sources:DirectSource[],request=fetch,solana?:string){
 const amount=BigInt(gross)
 const inputs=sources.map(s=>({domain:s.chain==='base'?6 as const:26 as const,depositor:s.address}))
 const {pending,rows,total}=await gatewayHoldings(solana?[...inputs,{domain:5,depositor:solana}]:inputs,request,AbortSignal.timeout(5000))
 if(pending)return {state:'pending'} as const
 for(const s of sources){
  const domain=s.chain==='base'?6:26
  const cash=rows.find(r=>r.domain===domain)!.cash
  if(cash<=amount)continue
  const salt=('0x'+randomBytes(32).toString('hex')) as Hex
  const spec=earnDepositSpec(vault,wallet,amount,salt,s.address,s.chain)
  const {cost,limit,height}=await estimateDirect(spec,request)
  if(amount+limit>cash)continue
  const ceiling=(limit*120n+99n)/100n
  const maxFee=String(ceiling+amount>cash?cash-amount:ceiling)
  return {state:'direct',plan:{...s,height,salt,maxFee,estimatedFee:String(cost)},spec} as const
 }
 const sol=rows.find(r=>r.domain===5)?.cash??0n
 if(total>amount&&sol>0n&&total-sol<=amount)return {state:'solana-cash',available:sol,fragmented:total>sol} as const
 return {state:total-sol>amount&&rows.filter(r=>r.domain!==5&&r.cash>0n).length>1?'split':'insufficient'} as const
}
export type DirectPlan=Extract<Awaited<ReturnType<typeof directQuote>>,{state:'direct'}>['plan']
export function directShares(vault:Vault,wallet:Hex,amount:bigint,r:import('viem').TransactionReceipt){
 check(r.status==='success'&&r.logs.every(l=>!l.removed&&l.transactionHash===r.transactionHash&&l.blockHash===r.blockHash))
 const target=vaults[vault]
 const logs=r.logs.filter(l=>l.address.toLowerCase()===target)
 const deposits=parseEventLogs({abi,eventName:'Deposit',logs}).filter(e=>e.args.owner.toLowerCase()===wallet&&e.args.sender.toLowerCase()===handler)
 check(deposits.length===1)
 const {assets,shares}=deposits[0].args
 check(assets===amount&&shares>0n)
 const transfers=parseEventLogs({abi,eventName:'Transfer',logs})
 check(transfers.filter(e=>e.args.from===zeroAddress&&e.args.to.toLowerCase()===wallet&&e.args.value===shares).length===1)
 const tokens=parseEventLogs({abi,eventName:'Transfer',logs:r.logs.filter(l=>l.address.toLowerCase()===usdc)})
 check(tokens.some(e=>e.args.from.toLowerCase()===handler&&e.args.to.toLowerCase()===target&&e.args.value===amount))
 return shares
}

import {solanaEarnSpec} from './gateway-unified.js'
import {transferHash} from './gateway-delivery.mjs'
export type SolPlan={address:string;walletId:string;maxFee:string;height:string;salt:string}
export async function solanaEstimate(spec:ReturnType<typeof solanaEarnSpec>,request=fetch){
 return estimateDirect(spec,request)
}
