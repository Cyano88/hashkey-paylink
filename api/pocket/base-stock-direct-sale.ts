import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {createPublicClient,http,parseAbi,encodeFunctionData,keccak256,isAddress,zeroAddress,type Address} from 'viem'
import {base} from 'viem/chains'
import type {Controls} from './base-stock-orders.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {baseStocks} from './base-stock-assets.js'

const stock='0xb20000000000000000000078ee7ce2fe4908108c'
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const router='0x698cb2b6dd822994581fea6ea4fc755d1363a92f'
const factory='0xf8f2eb4940cfe7d13603dddd87f123820fc061ef'
const pool='0x853f5f1b92b16714fe6cda67caad0856b83c7ab9'
const quoter='0x514c8b5f54112481e28028f1166bd78501089259'
const abi=parseAbi([
 'function factory() view returns (address)',
 'function getPool(address,address,int24) view returns (address)',
 'function balanceOf(address) view returns (uint256)',
 'function uiMultiplier() view returns (uint256)',
 'function allowance(address,address) view returns (uint256)',
 'function quoteExactInputSingle((address,address,uint256,int24,uint160)) returns (uint256,uint160,uint32,uint256)',
 'function exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)',
 'function transfer(address,uint256) returns (bool)',
 'function approve(address,uint256) returns (bool)',
 'function executeBatch((address target,uint256 value,bytes data)[] calls)'
])
function check(v:unknown):asserts v{if(!v)throw Error('Sale unavailable')}
export async function salePrice(amount:bigint,buy=false){
 const rpc=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL,{retryCount:0,timeout:5500})})
 check(amount>0n&&baseStocks.NVDAc.address===stock&&await rpc.getChainId()===8453)
 const [[owner,market],quote]=await Promise.all([rpc.multicall({allowFailure:false,contracts:[
   {address:router,abi,functionName:'factory'},{address:factory,abi,functionName:'getPool',args:[stock,usdc,10]}
 ]}),rpc.simulateContract({address:quoter,abi,functionName:'quoteExactInputSingle',args:[[buy?usdc:stock,buy?stock:usdc,amount,10,0n]]})])
 check(owner.toLowerCase()===factory&&market.toLowerCase()===pool&&quote.result[0]>0n)
 return quote.result[0]
}

export function saleBatch(wallet:Address,amount:bigint,minimum:bigint,deadline:number){
 check(isAddress(wallet)&&wallet!==zeroAddress&&amount>0n&&minimum>0n&&Number.isSafeInteger(deadline))
 const approve=(value:bigint)=>({target:stock as Address,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[router,value]})})
 const swap=encodeFunctionData({abi,functionName:'exactInputSingle',args:[[stock,usdc,10,wallet,BigInt(deadline),amount,minimum,0n]]})
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[approve(0n),approve(amount),{target:router,value:0n,data:swap},approve(0n)]]})
}

export function purchaseFee(gross:bigint){return gross*30n/10000n}

export function purchaseBatch(wallet:Address,gross:bigint,minimum:bigint,deadline:number){
 check(isAddress(wallet)&&wallet!==zeroAddress&&gross>0n&&minimum>0n&&Number.isSafeInteger(deadline))
 const fee=purchaseFee(gross),net=gross-fee
 const token=(data:ReturnType<typeof encodeFunctionData>)=>({target:usdc as Address,value:0n,data})
 const approve=(value:bigint)=>token(encodeFunctionData({abi,functionName:'approve',args:[router,value]}))
 const swap=encodeFunctionData({abi,functionName:'exactInputSingle',args:[[usdc,stock,10,wallet,BigInt(deadline),net,minimum,0n]]})
 const calls=[approve(0n),approve(net),{target:router as Address,value:0n,data:swap},approve(0n)]
 if(fee)calls.push(token(encodeFunctionData({abi,functionName:'transfer',args:[EVM_PLATFORM_TREASURY,fee]})))
 return encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})
}

export const directSale:Controls['step']=async(saved,session,{reserve,eligible})=>{
 const {owner,walletId,expected:e,operationKey,symbol,side,inputUnits}=saved
 const wallet=e.taker,amount=BigInt(inputUnits),min=BigInt(e.minimumOutputUnits),out=BigInt(e.expectedOutputUnits)
 const review=saved.review as {route:string;deadline:number}
 const buy=side==='buy',fee=buy?purchaseFee(amount):0n
 check(review.route===(buy?'nvda-direct-buy-v1':'nvda-direct-v1')&&saved.stage==='review'&&session.owner===owner&&session.userToken&&!session.signature&&
  symbol==='NVDAc'&&(buy||side==='sell')&&isAddress(wallet)&&e.fromToken===(buy?usdc:stock)&&e.toToken===(buy?stock:usdc)&&e.fromAmount===String(amount-fee)&&
  saved.platformFeeUsdcUnits===String(fee)&&saved.quotedFeeUsdcUnits===String(fee)&&min<=out&&min*100n>=out*99n&&
  review.deadline*1000>=saved.expiresAt&&review.deadline*1000<=Date.now()+65000&&Date.now()<saved.expiresAt)
 const data=(buy?purchaseBatch:saleBatch)(wallet,amount,min,review.deadline)
 check(keccak256(data)===e.calldataHash&&await eligible(owner,symbol,side))
 const link=await readCircleLink(circleLinkKey(owner,'base','payment'))
 check(link?.privyUserId===owner&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'&&
   link.circleWalletId===walletId&&link.circleWalletAddress.toLowerCase()===wallet.toLowerCase())
 const {estimateCircleOwnedEvmBatch,createCircleGasStationEvmChallenge}=await import('../circle-solana-email.js')
 const args={userToken:session.userToken,walletId,walletAddress:wallet,chain:'base' as const,callData:data}
 const [gas,price]=await Promise.all([estimateCircleOwnedEvmBatch(args),salePrice(amount-fee,buy)])
 check(Number.isFinite(Number(gas))&&Number(gas)>0&&price>=min&&Date.now()+5000<saved.expiresAt)
 check(await reserve({owner,operationKey,orderId:saved.orderId},'execution'))
 const response=await createCircleGasStationEvmChallenge({...args,refId:'stock:'+operationKey,idempotencyKey:operationKey})
 check(response?.challengeId)
 return {state:'trade-approval',challengeId:response.challengeId}
}
