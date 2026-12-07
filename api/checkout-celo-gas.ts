import {encodeFunctionData,erc20Abi,formatUnits,getAddress,parseUnits,type Hex} from 'viem'
import {POCKET_CELO,TEXTILE_CELO_REACTOR} from '../src/pocket/lib/pocketCelo.js'
import {readReviewedQuote} from './checkout-celo-quote.js'
import {inboundBridgeClient} from './pocket/inbound-bridge-networks.js'
import {estimatePrivyValueBatchGas,type XLayerCostRpc} from './pocket/xlayer-sponsored-cost.js'

type Firm=NonNullable<Awaited<ReturnType<typeof readReviewedQuote>>>
type Order={id:string;amount:string;recipient:string;expiresAt:string}
export function celoCheckoutCalls(order:Order,payer:string,firm:Firm,now:number){
 const review=firm.review
 if(order.id!==review.orderId||getAddress(payer)!==getAddress(review.payer)||order.amount!==review.merchantCngn||
    getAddress(order.recipient)===getAddress(payer)||getAddress(firm.reactor)!==getAddress(TEXTILE_CELO_REACTOR)||!(Date.parse(review.expiresAt)>now)||!(Date.parse(order.expiresAt)>now))throw Error('Refresh the payment price.')
 const {USDT,cNGN}=POCKET_CELO.assets
 const debit=parseUnits(review.debitUsdt,USDT.decimals),credit=parseUnits(order.amount,cNGN.decimals)
 if(debit<=0n||credit<=0n)throw Error('Invalid payment amount.')
 const call=(to:string,data:Hex)=>({to:getAddress(to),data,value:'0x0' as const})
 const approve=(units:bigint)=>call(USDT.address,encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[getAddress(firm.reactor),units]}))
 // A single Privy batch resets any prior allowance, converts the exact order and pays the QR wallet.
 return [approve(0n),approve(debit),call(firm.reactor,firm.swapData as Hex),
  call(cNGN.address,encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[getAddress(order.recipient),credit]}))]
}

export async function prepareCeloCheckoutGas(order:Order,payer:string,rfqId:string,deps={
 read:readReviewedQuote,now:Date.now,
 rpc:():XLayerCostRpc=>{const client=inboundBridgeClient('celo');return (method,params)=>client.request({method,params} as any)},
 simulate:estimatePrivyValueBatchGas,
}){
 const quote=await deps.read(rfqId)
 if(!quote||quote.review.rfqId!==rfqId)throw Error('Refresh the payment price.')
 const calls=celoCheckoutCalls(order,payer,quote,deps.now())
 const address=getAddress(payer),rpc=deps.rpc()
 const [gas,bundler,spot,balance]=await Promise.all([
  deps.simulate(rpc,address,calls,42220),rpc('rundler_getUserOperationGasPrice',[]),
  rpc('eth_gasPrice',[]),rpc('eth_getBalance',[address,'latest']),
 ])
 const quantity=(v:unknown)=>{
  if(typeof v!=='string'||!/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/i.test(v))throw Error('Could not check the network fee.')
  return BigInt(v)
 }
 const suggested=quantity(bundler?.suggested?.maxFeePerGas),market=quantity(spot)
 if(suggested<=0n||market<=0n)throw Error('Could not check the network fee.')
 const fee=(gas.totalGas+25000n)*(suggested>market?suggested:market)
 const until=Math.min(Date.parse(order.expiresAt),Date.parse(quote.review.expiresAt),deps.now()+30000)
 if(until<=deps.now())throw Error('Refresh the payment price.')
 return {rfqId,networkFeeCelo:formatUnits(fee,18),gasCovered:quantity(balance)>=fee,expiresAt:new Date(until).toISOString()}
}
