import {bscSendCalls,type BscSendQuote} from '../../src/pocket/lib/pocketBscSend.js'
import {estimatePrivyValueBatchGas,type XLayerCostRpc} from './xlayer-sponsored-cost.js'
import {priceBscSponsorship,type BscFeePolicy,type BscFeePrice} from './bsc-fee-estimator.js'
const fail=():never=>{throw Error('BNB Chain network fee is temporarily unavailable.')}
const quantity=(v:unknown):bigint=>{if(typeof v!=='string'||!/^0x[0-9a-f]{1,64}$/i.test(v))return fail();return BigInt(v)}
// Fee bounds are configured in 18-decimal dollar units, never in whole BNB.
export function nativeBnbLimits(policy:BscFeePolicy,price:BscFeePrice){
 const rate=price.scaled8
 if(rate<=0n)return fail()
 return {...policy,minimumFeeUnits:(policy.minimumFeeUnits*100000000n+rate-1n)/rate,
  maximumFeeUnits:policy.maximumFeeUnits*100000000n/rate}
}
export function createBscSendFeeEstimator(d:{rpc:XLayerCostRpc;prices(asset:BscSendQuote['asset']):Promise<{bnb:BscFeePrice;stable:BscFeePrice}>;policy:BscFeePolicy;now?():number}){
 const policy=structuredClone(d.policy),now=d.now||Date.now
 return async(q:BscSendQuote)=>{
  const calls=bscSendCalls(q,now())
  const [gas,suggestion,spot,prices]=await Promise.all([
   estimatePrivyValueBatchGas(d.rpc,q.walletAddress,calls,56),d.rpc('rundler_getUserOperationGasPrice',[]),d.rpc('eth_gasPrice',[]),d.prices(q.asset),
  ])
  const suggested=quantity(suggestion?.suggested?.maxFeePerGas),nativePrice=quantity(spot)
  if(suggested<=0n||nativePrice<=0n)return fail()
  const blockNumber=quantity(suggestion?.blockNumber)
  const block=await d.rpc('eth_getBlockByNumber',['0x'+blockNumber.toString(16),false])
  if(quantity(block?.number)!==blockNumber||!/^0x[0-9a-f]{64}$/i.test(block?.hash))return fail()
  const blockTime=Number(quantity(block.timestamp))*1000
  if(!Number.isSafeInteger(blockTime)||blockTime>now()+5000||blockTime+30000<=now())return fail()
  const networkWei=(gas.totalGas+25000n)*(suggested>nativePrice?suggested:nativePrice)
  const limits=q.asset==='BNB'?nativeBnbLimits(policy,prices.bnb):policy
  const denomination=q.asset==='BNB'?prices.bnb:prices.stable
  const fee=priceBscSponsorship(networkWei,prices.bnb,denomination,limits,now())
  const coverage=priceBscSponsorship(networkWei,prices.bnb,denomination,{...limits,marginBps:0},now())
  // Evidence freshness and the user's review deadline are separate. Prepare
  // and submit both reprice the exact approved batch against fresh evidence.
  const expiresAt=q.expiresAt
  if(expiresAt<=now())return fail()
  return {feeUnits:String(fee),coverageFeeUnits:String(coverage),expiresAt}
 }
}
