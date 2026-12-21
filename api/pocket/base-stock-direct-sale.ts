import {okxStockBatch,okxStockFallback} from './base-stock-okx.js'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {createPublicClient,http,parseAbi,encodeFunctionData,keccak256,isAddress,zeroAddress,type Address,type Hex} from 'viem'
import {base} from 'viem/chains'
import type {Controls} from './base-stock-orders.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {baseStocks,directStockReview} from './base-stock-assets.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const venues={
 aero:{router:'0x698cb2b6dd822994581fea6ea4fc755d1363a92f',factory:'0xf8f2eb4940cfe7d13603dddd87f123820fc061ef',quoter:'0x514c8b5f54112481e28028f1166bd78501089259',tiers:[1,10,50,80,100,150,200,500,2000]},
 uni:{router:'0x2626664c2603336e57b271c5c0b26f421741e481',factory:'0x33128a8fc17869897dce68ed026d694621f6fdfd',quoter:'0x3d4e44eb1374240ce5f1b871ab261cd16335b76a',tiers:[100,500,3000,10000]}
} as const
type Venue=keyof typeof venues
const uniAbi=parseAbi([
 'function getPool(address,address,uint24) view returns (address)',
 'function quoteExactInputSingle((address,address,uint256,uint24,uint160)) returns (uint256,uint160,uint32,uint256)',
 'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns (uint256)',
 'function multicall(uint256,bytes[]) payable returns (bytes[])'
])
function validTier(venue:Venue,tick:number){
 return Object.hasOwn(venues,venue)&&venues[venue].tiers.some(t=>t===tick)
}
function swapData(venue:Venue,from:Address,to:Address,tick:number,wallet:Address,deadline:number,input:bigint,minimum:bigint){
 if(venue==='aero')return encodeFunctionData({abi,functionName:'exactInputSingle',args:[[from,to,tick,wallet,BigInt(deadline),input,minimum,0n]]})
 // SwapRouter02 checks expiry on the outer multicall, not exactInputSingle.
 const trade=encodeFunctionData({abi:uniAbi,functionName:'exactInputSingle',args:[[from,to,tick,wallet,input,minimum,0n]]})
 return encodeFunctionData({abi:uniAbi,functionName:'multicall',args:[BigInt(deadline),[trade]]})
}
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
function stockAddress(symbol:string){
 const address=Object.hasOwn(baseStocks,symbol)?baseStocks[symbol].address:''
 check(isAddress(address)&&address!==zeroAddress&&address!==usdc&&baseStocks[symbol].decimals===8)
 return address
}

export async function salePrice(amount:bigint,buy:boolean,symbol:string,pinned?:number,venue:Venue='aero'){
 const stock=stockAddress(symbol)
 const rpc=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL||'https://mainnet.base.org',{retryCount:0,timeout:5500})})
 check(amount>0n&&(pinned===undefined||validTier(venue,pinned))&&await rpc.getChainId()===8453)
 const sources:Venue[]=pinned===undefined?['aero','uni']:[venue]
 const paths=sources.flatMap(v=>(pinned===undefined?venues[v].tiers:[pinned]).map(tick=>({v,tick})))
 const [owners,pools]=await Promise.all([
   rpc.multicall({contracts:sources.flatMap(v=>[venues[v].router,venues[v].quoter].map(address=>({address,abi,functionName:'factory' as const})))}),
   rpc.multicall({batchSize:4096,contracts:paths.map(({v,tick})=>({
     address:venues[v].factory,abi:v==='uni'?uniAbi:abi,functionName:'getPool' as const,args:[stock,usdc,tick] as const
   }))})
 ])
 const live=paths.filter(({v},i)=>{
   const j=sources.indexOf(v)*2
   return owners[j]?.result?.toLowerCase()===venues[v].factory&&owners[j+1]?.result?.toLowerCase()===venues[v].factory&&
    pools[i]?.status==='success'&&pools[i].result!==zeroAddress
 })
 if(!live.length)return null
 // Bound heavy quoter simulations to three 164-byte calls per RPC batch.
 const quotes=await rpc.multicall({batchSize:492,contracts:live.map(({v,tick})=>({
   address:venues[v].quoter,abi:v==='uni'?uniAbi:abi,functionName:'quoteExactInputSingle' as const,
   args:[[buy?usdc:stock,buy?stock:usdc,amount,tick,0n]] as const
 }))})
 let best:{out:bigint;tick:number;venue:Venue}|null=null
 for(const [i,q] of quotes.entries()){
   if(q.status!=='success')continue
   const [out,after]=q.result
   // Reject exhausted liquidity at either end of the concentrated price range.
   if(after<=4295128740n||after>=1461446703485210103287273052203988822378723970341n)continue
   if(out>(best?.out??0n))best={out,tick:live[i].tick,venue:live[i].v}
 }
 return best
}

export function saleBatch(wallet:Address,amount:bigint,minimum:bigint,deadline:number,symbol:string,tick:number,venue:Venue='aero'){
 const stock=stockAddress(symbol)
 check(validTier(venue,tick))
 const {router}=venues[venue]
 check(isAddress(wallet)&&wallet!==zeroAddress&&amount>0n&&minimum>0n&&Number.isSafeInteger(deadline))
 const approve=(value:bigint)=>({target:stock as Address,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[router,value]})})
 const swap=swapData(venue,stock,usdc,tick,wallet,deadline,amount,minimum)
 return encodeFunctionData({abi,functionName:'executeBatch',args:[[approve(0n),approve(amount),{target:router,value:0n,data:swap},approve(0n)]]})
}

export function purchaseFee(gross:bigint){return gross*30n/10000n}

export function purchaseBatch(wallet:Address,gross:bigint,minimum:bigint,deadline:number,symbol:string,tick:number,venue:Venue='aero'){
 const stock=stockAddress(symbol)
 check(validTier(venue,tick))
 const {router}=venues[venue]
 check(isAddress(wallet)&&wallet!==zeroAddress&&gross>0n&&minimum>0n&&Number.isSafeInteger(deadline))
 const fee=purchaseFee(gross),net=gross-fee
 const token=(data:ReturnType<typeof encodeFunctionData>)=>({target:usdc as Address,value:0n,data})
 const approve=(value:bigint)=>token(encodeFunctionData({abi,functionName:'approve',args:[router,value]}))
 const swap=swapData(venue,usdc,stock,tick,wallet,deadline,net,minimum)
 const calls=[approve(0n),approve(net),{target:router as Address,value:0n,data:swap},approve(0n)]
 if(fee)calls.push(token(encodeFunctionData({abi,functionName:'transfer',args:[EVM_PLATFORM_TREASURY,fee]})))
 return encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})
}

// Prefer direct quotes, querying the aggregator only when the independent
// price floor cannot be met. No parallel provider fees or additional prompt.
export async function stockRoute(wallet:Address,amount:bigint,buy:boolean,symbol:string,reference:bigint,direct:Awaited<ReturnType<typeof salePrice>>,protect=0n){
 const fee=buy?purchaseFee(amount):0n
 if(!direct||direct.out<reference)return okxStockFallback({wallet,amount,buy,symbol,fee},reference,undefined,protect).catch(()=>null)
 const {out,tick,venue}=direct
 const floor=(out*99n+99n)/100n
 const required=floor>reference?floor:reference
 const minimum=protect>required&&protect<=out?protect:required
 const deadline=Math.floor(Date.now()/1000)+60
 const callData=(buy?purchaseBatch:saleBatch)(wallet,amount,minimum,deadline,symbol,tick,venue)
 return {out,minimum,deadline,callData,details:{tick,venue}}
}

export const directSale:Controls['step']=async(saved,session,{reserve,eligible})=>{
 const {owner,walletId,expected:e,operationKey,symbol,side,inputUnits}=saved
 const wallet=e.taker,amount=BigInt(inputUnits),min=BigInt(e.minimumOutputUnits),out=BigInt(e.expectedOutputUnits)
 const review=saved.review as {route:string;deadline:number;tick?:number;venue?:Venue|'okx';data?:Hex}
 const venue=review.venue===undefined?'aero':review.venue
 const stock=stockAddress(symbol),tick=review.route.startsWith('nvda-')?10:review.tick
 check(venue==='okx'?review.data&&tick===undefined&&!review.route.startsWith('nvda-'):typeof tick==='number'&&validTier(venue,tick))
 const buy=side==='buy',fee=buy?purchaseFee(amount):0n
 check(directStockReview(symbol,side,review)&&saved.stage==='review'&&session.owner===owner&&session.userToken&&!session.signature&&
  (buy||side==='sell')&&isAddress(wallet)&&e.fromToken===(buy?usdc:stock)&&e.toToken===(buy?stock:usdc)&&e.fromAmount===String(amount-fee)&&
  saved.platformFeeUsdcUnits===String(fee)&&saved.quotedFeeUsdcUnits===String(fee)&&min<=out&&min*100n>=out*99n&&
  review.deadline*1000>=saved.expiresAt&&review.deadline*1000<=Date.now()+65000&&Date.now()<saved.expiresAt)
 const data=venue==='okx'?okxStockBatch({wallet,amount,buy,symbol,fee},review.data!,out,min,review.deadline):
   (buy?purchaseBatch:saleBatch)(wallet,amount,min,review.deadline,symbol,tick!,venue)
 check(keccak256(data)===e.calldataHash)
 const [allowed,link,{prepareCircleGasStationBatch}]=await Promise.all([
   eligible(owner,symbol,side),readCircleLink(circleLinkKey(owner,'base','payment')),import('../circle-solana-email.js')
 ])
 check(allowed)
 check(link?.privyUserId===owner&&link.chain==='base'&&link.purpose==='payment'&&link.circleBlockchain==='BASE'&&
   link.circleWalletId===walletId&&link.circleWalletAddress.toLowerCase()===wallet.toLowerCase())
 const args={userToken:session.userToken,walletId,walletAddress:wallet,chain:'base' as const,callData:data}
 const [{gas,issue},price]=await Promise.all([prepareCircleGasStationBatch(args),venue==='okx'?null:salePrice(amount-fee,buy,symbol,tick,venue)])
 check(Number.isFinite(Number(gas))&&Number(gas)>0&&(venue==='okx'||price&&price.out>=min)&&Date.now()+5000<saved.expiresAt)
 check(await reserve({owner,operationKey,orderId:saved.orderId},'execution'))
 check(Date.now()+5000<saved.expiresAt)
 const response=await issue({refId:'stock:'+operationKey,idempotencyKey:operationKey})
 check(response?.challengeId)
 return {state:'trade-approval',challengeId:response.challengeId}
}
