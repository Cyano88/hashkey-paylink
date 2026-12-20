import {encodeAbiParameters,getAddress,isAddress,parseAbiParameters,padHex,size,zeroAddress,type Hex} from 'viem'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {baseStocks} from './base-stock-assets.js'
import {directTyped,estimateDirect} from './base-earn-direct.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const word=(value:Hex)=>padHex(value,{size:32})
function check(ok:unknown):asserts ok{if(!ok)throw Error('Stock cash review unavailable')}
type Order={
 symbol:string;inputUnits:string;expectedOutputUnits:string;minimumOutputUnits:string
 wallet:Hex;source:Hex;chain:'base'|'arc';salt:Hex;deadline:number
}
// Unsigned design candidate only. The deployment and allowed venue must be pinned by
// Pocket. Never accept a wrapper address, calldata or a fee destination from a phone.
export function stockCashSpec(order:Order,wrapper:Hex,now:number){
 const {symbol,inputUnits,expectedOutputUnits,minimumOutputUnits,wallet,source,chain,salt,deadline}=order
 const stock=baseStocks[symbol]?.address
 check(stock&&isAddress(stock)&&[wallet,source,wrapper].every(a=>isAddress(a)&&getAddress(a)!==zeroAddress))
 check(chain==='arc'||chain==='base'&&getAddress(source)===getAddress(wallet))
 check(![wallet,source,stock,usdc,EVM_PLATFORM_TREASURY].some(a=>a.toLowerCase()===wrapper.toLowerCase()))
 check(/^0x[a-f0-9]{64}$/i.test(salt)&&BigInt(salt)>0n)
 check(Number.isSafeInteger(deadline)&&deadline>now&&deadline<=now+300)
 check(/^[1-9]\d{0,14}$/.test(inputUnits)&&[expectedOutputUnits,minimumOutputUnits].every(s=>/^[1-9]\d{0,35}$/.test(s)))
 const gross=BigInt(inputUnits),fee=gross*30n/10000n,min=BigInt(minimumOutputUnits),quoted=BigInt(expectedOutputUnits)
 check(min<=quoted&&min*100n>=quoted*99n)
 // Version 1 binds exact USDC input, output floor, recipient, fee, treasury and expiry.
 // The wrapper must enforce these terms and revert the mint if any condition fails.
 const hookData=encodeAbiParameters(parseAbiParameters('uint8,address,address,uint256,uint256,uint256,address,uint64'),
  [1,wallet,stock,gross-fee,min,fee,EVM_PLATFORM_TREASURY,BigInt(deadline)])
 check(size(hookData)<=1024)
 return {version:1,sourceDomain:chain==='base'?6:26,destinationDomain:6,
  sourceContract:word('0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
  destinationContract:word('0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
  sourceToken:word(chain==='base'?usdc:'0x3600000000000000000000000000000000000000'),
  destinationToken:word(usdc),sourceDepositor:word(source),sourceSigner:word(source),
  destinationCaller:word(wrapper),destinationRecipient:word(wrapper),value:String(gross),salt,hookData}
}

// No submission or wallet SDK access. Exercise only with an injected estimate transport.
export async function previewSingleStockIntent(order:Order,wrapper:Hex,balance:bigint,request:typeof fetch,now=()=>Math.floor(Date.now()/1000)){
 check(typeof request==='function')
 const snapshot=structuredClone(order)
 const spec=stockCashSpec(snapshot,wrapper,now())
 const {cost,limit,height}=await estimateDirect(spec,request)
 check(now()<snapshot.deadline)
 const gross=BigInt(spec.value),fee=gross*30n/10000n
 if(balance<gross+limit)return {state:'insufficient',executable:false} as const
 const {digest}=directTyped(spec,String(limit),height)
 return {state:'preview',executable:false,digest,swapUnits:String(gross-fee),
  estimatedFeeUnits:String(fee+cost),maxDebitUnits:String(gross+limit),
  minimumOutputUnits:snapshot.minimumOutputUnits} as const
}
