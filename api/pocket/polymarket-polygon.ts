import {createPublicClient,http,parseAbi,parseEventLogs,erc20Abi,getAddress,zeroAddress,type Address,type Hex,type TransactionReceipt} from 'viem'
import {polygon} from 'viem/chains'
import {readCircleLink,circleLinkKey} from '../privy-circle-link.js'
import {polygonPredict as p,polygonCalls} from '../../src/pocket/lib/polygonPredict.js'

const pool='0xD36ec33c8bed5a9F7B6630855f1533455b98a418'
const abi=parseAbi(['function paused(address) view returns (bool)','function COLLATERAL_TOKEN() view returns (address)',
 'function quoteExactInputSingle((address,address,uint256,uint24,uint160)) returns (uint256,uint160,uint32,uint256)',
 'function quoteExactOutputSingle((address,address,uint256,uint24,uint160)) returns (uint256,uint160,uint32,uint256)'])
const check=(ok:unknown)=>{if(!ok)throw Error('Polygon transfers unavailable')}
function rpc(){
 const url=process.env.POLYMARKET_RPC_URL?.trim()||process.env.POLYGON_RPC_URL?.trim()
 if(!url?.startsWith('https://'))throw Error('Polygon RPC unavailable')
 return createPublicClient({chain:polygon,transport:http(url,{timeout:5000,retryCount:0})})
}
export function polygonAccount(user:string):Promise<{wallet:Address;walletId:string}>
export function polygonAccount(user:string,optional:boolean):Promise<{wallet:Address;walletId:string}|null>
export async function polygonAccount(user:string,optional=false){
 const link=await readCircleLink(circleLinkKey(user,'polygon','payment'))
 if(!link&&optional)return null
 if(!link||link.privyUserId!==user||link.chain!=='polygon'||link.circleBlockchain!=='MATIC'||link.purpose!=='payment'||!link.circleWalletId||getAddress(link.circleWalletAddress)===zeroAddress)throw Error('Check Polygon wallet')
 return {wallet:getAddress(link.circleWalletAddress),walletId:link.circleWalletId}
}
export async function polygonBalance(wallet:Address){
 const c=rpc()
 const [chain,amount]=await Promise.all([c.getChainId(),c.readContract({address:p.usdc,abi:erc20Abi,functionName:'balanceOf',args:[wallet]})])
 check(chain===137)
 return amount
}
export async function polygonQuote(fund:boolean,value:string){
 if(!/^[1-9]\d{0,17}$/.test(value)||BigInt(value)<1000000n)throw Error('Minimum is $1.')
 const c=rpc(),amount=BigInt(value),address=fund?p.on:p.off
 const [chain,head]=await Promise.all([c.getChainId(),c.getBlock({blockTag:'latest'})])
 check(chain===137&&!!head.hash&&Math.abs(Date.now()-Number(head.timestamp)*1000)<60000)
 const blockNumber=head.number
 const quote=(out:boolean,n:bigint)=>c.simulateContract({address:p.quoter,abi,blockNumber,functionName:out?'quoteExactOutputSingle':'quoteExactInputSingle',
  args:[[fund?p.usdc:p.bridged,fund?p.bridged:p.usdc,n,100,0n]]}).then(r=>r.result[0])
 const [paused,token,estimate]=await Promise.all([c.readContract({address,abi,blockNumber,functionName:'paused',args:[p.bridged]}),
 c.readContract({address,abi,blockNumber,functionName:'COLLATERAL_TOKEN'}),quote(false,amount)])
 check(!paused&&getAddress(token)===getAddress(p.cash))
 const minimum=estimate*999n/1000n
 check(minimum*1000n>=amount*995n&&estimate*1000n<=amount*1005n)
 const expectedDebit=fund?await quote(true,minimum):amount
 check(expectedDebit>0n&&expectedDebit<=amount)
 return {polygon:true as const,feeUsdUnits:'0',estimate:String(fund?minimum:estimate),minimumUnits:String(minimum),expires:Date.now()+90000}
}
export function polygonSettlement(fund:boolean,r:{market:Address;wallet:Address;amount:string;minimumUnits:string;expires:number},tx:Hex,receipt:TransactionReceipt){
 polygonCalls(fund,r)
 check(/^0x[0-9a-f]{64}$/i.test(tx)&&receipt.status==='success'&&receipt.transactionHash.toLowerCase()===tx.toLowerCase()&&!receipt.logs.some(l=>l.removed))
 const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()
 const logs=parseEventLogs({abi:erc20Abi,eventName:'Transfer',strict:true,logs:receipt.logs})
 function movement(token:Address,from:Address,to:Address){
  const rows=logs.filter(l=>same(l.address,token)&&(same(l.args.from,r.wallet)||same(l.args.to,r.wallet)||same(l.args.from,r.market)||same(l.args.to,r.market)))
  if(rows.length!==1||!same(rows[0].args.from,from)||!same(rows[0].args.to,to))throw Error('Unmatched Polygon payment')
  return rows[0].args.value
 }
 const usdc=movement(p.usdc,fund?r.wallet:pool,fund?pool:r.wallet)
 const cash=movement(p.cash,fund?zeroAddress:r.market,fund?r.market:p.cash)
 check(usdc>0n&&(fund?usdc<=BigInt(r.amount)&&cash===BigInt(r.minimumUnits):cash===BigInt(r.amount)&&usdc>=BigInt(r.minimumUnits)))
 return {credited:String(fund?cash:usdc),debited:String(fund?usdc:cash)}
}
