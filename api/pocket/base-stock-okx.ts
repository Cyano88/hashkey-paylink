import {decodeFunctionData,encodeFunctionData,formatUnits,isAddress,parseAbi,zeroAddress,type Address,type Hex} from 'viem'
import {readStockSwapFee} from '../../src/pocket/lib/pocketXStocksSwap.js'
import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {okxGet} from './xstocks-swap-provider.js'
import {baseStocks} from './base-stock-assets.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const router='0x67d03631fe51b741c0c00c4e16eb662ac84381df'
const spender='0x57df6092665eb6058de53939612413ff4b09114e'
const abi=parseAbi([
 'function dagSwapTo(uint256,address,(uint256,address,uint256,uint256,uint256),(address[],address[],uint256[],bytes[],uint256)[])',
 'function approve(address,uint256)',
 'function transfer(address,uint256)',
 'function executeBatch((address target,uint256 value,bytes data)[] calls)'
])
function check(v:unknown):asserts v {if(!v)throw Error('Unsupported Base stock route')}
type Input={symbol:string;buy:boolean;wallet:Address;amount:bigint;fee:bigint}
function tokens(i:Input){
 check(Object.hasOwn(baseStocks,i.symbol)&&isAddress(i.wallet)&&i.wallet!==zeroAddress&&i.amount>0n)
 check(i.fee===(i.buy?i.amount*30n/10000n:0n))
 const stock=baseStocks[i.symbol].address
 check(isAddress(stock)&&stock!==zeroAddress&&stock!==usdc)
 return {from:i.buy?usdc:stock,to:i.buy?stock:usdc,net:i.amount-i.fee}
}

// Rebuild with Pocket's shorter expiry and stricter minimum. Only a recognised
// positive-slippage trailer may follow the canonical single-recipient swap.
export function okxStockBatch(i:Input,data:Hex,out:bigint,min:bigint,deadline:number){
 const {from,to,net}=tokens(i)
 check(Number.isSafeInteger(deadline)&&deadline>0&&out>=min&&min>0n&&min*100n>=out*99n)
 check(typeof data==='string'&&data.length<56000&&/^0x[0-9a-f]+$/.test(data))
 const decoded=decodeFunctionData({abi,data})
 check(decoded.functionName==='dagSwapTo')
 const [id,wallet,[input,output,amount,floor,expires],paths]=decoded.args
 check(wallet.toLowerCase()===i.wallet.toLowerCase()&&input===BigInt(from)&&output.toLowerCase()===to&&amount===net)
 check(floor>0n&&floor<=min&&floor*100n>=out*99n&&expires>=BigInt(deadline)&&paths.length>0)
 const original=encodeFunctionData({abi,functionName:'dagSwapTo',args:decoded.args})
 check(data.startsWith(original))
 const tail=data.slice(original.length)
 if(tail){
   check(tail.length===128)
   const fee=readStockSwapFee({tx:{from:i.wallet,to:router,data,value:'0'},expectedOut:formatUnits(out,i.buy?8:6),decimalsOut:i.buy?8:6})
   check(fee&&fee.capPercent>0&&fee.capPercent<=10)
 }
 const swap=encodeFunctionData({abi,functionName:'dagSwapTo',args:[id,wallet,[input,output,amount,min,BigInt(deadline)],paths]})
 const approve=(value:bigint)=>({target:from,value:0n,data:encodeFunctionData({abi,functionName:'approve',args:[spender,value]})})
 const calls=[approve(0n),approve(net),{target:router as Address,value:0n,data:(swap+tail) as Hex},approve(0n)]
 if(i.fee)calls.push({target:usdc,value:0n,data:encodeFunctionData({abi,functionName:'transfer',args:[EVM_PLATFORM_TREASURY,i.fee]})})
 const batch=encodeFunctionData({abi,functionName:'executeBatch',args:[calls]})
 check(batch.length<=60000)
 return batch
}

export async function okxStockFallback(i:Input,reference:bigint,read=okxGet,protect=0n){
 const {from,to,net}=tokens(i)
 check(reference>0n)
 const response=await read('swap',{chainIndex:'8453',fromTokenAddress:from,toTokenAddress:to,amount:String(net),
   swapMode:'exactIn',userWalletAddress:i.wallet,swapReceiverAddress:i.wallet,slippagePercent:'0.5',
   autoSlippage:'false',priceImpactProtectionPercent:'3',disableRFQ:'true'},
   (url,init)=>fetch(url,{...init,signal:AbortSignal.timeout(5500)}))
 const {routerResult:r,tx}=response
 check(String(r.chainIndex)==='8453'&&r.fromToken.tokenContractAddress.toLowerCase()===from&&r.toToken.tokenContractAddress.toLowerCase()===to)
 check(String(r.fromTokenAmount)===String(net)&&/^[1-9]\d{0,35}$/.test(r.toTokenAmount)&&typeof r.toTokenAmount==='string')
 check(tx.from.toLowerCase()===i.wallet.toLowerCase()&&tx.to.toLowerCase()===router&&['0','0x0',0].includes(tx.value))
 const out=BigInt(r.toTokenAmount),data:Hex=tx.data.toLowerCase()
 if(out<reference)return null
 const deadline=Math.floor(Date.now()/1000)+60
 const limit=(out*995n+999n)/1000n
 const required=limit>reference?limit:reference
 const minimum=protect>required&&protect<=out?protect:required
 const callData=okxStockBatch(i,data,out,minimum,deadline)
 return {out,minimum,deadline,callData,details:{venue:'okx' as const,data}}
}
