import {createPublicClient,http,parseAbi,isAddressEqual,keccak256} from 'viem'
import {base} from 'viem/chains'
import {managedPurchaseHandler} from '../../contracts/stock-lab/managed-purchase.mjs'
import {pins} from '../../contracts/stock-lab/nvidia-pins.mjs'
import {baseStocks} from './base-stock-assets.ts'
import {stockStatus} from './base-stock-registry.ts'
import {verifiedPrivyUser} from '../local-currency-profile.ts'
import {queryDurablePostgres} from '../render-durable-store.ts'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.ts'
import {consumePocketPaymentApproval} from './payment-security.ts'
import {bankGatewayRuntime} from './gateway-review.ts'
import {cashStockOrders} from '../../contracts/stock-lab/order-store.mjs'
import {cashStockEvent} from '../circle-pocket-action-journal.ts'

const quoter='0x514c8B5f54112481E28028F1166Bd78501089259'
const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const abi=parseAbi(['function quoteExactInputSingle((address,address,uint256,int24,uint160)) returns (uint256,uint160,uint32,uint256)'])
export async function quoteNvidia(rpc,net){
 if(typeof net!=='bigint'||net<=0n||await rpc.getChainId()!==8453)throw Error('No stock quote')
 const {result}=await rpc.simulateContract({address:quoter,abi,functionName:'quoteExactInputSingle',
  args:[[usdc,baseStocks.NVDAc.address,net,10,0n]]})
 if(typeof result[0]!=='bigint'||result[0]<=0n)throw Error('No stock quote')
 return result[0]
}
export function configured(env){
 return env.POCKET_BASE_STOCK_CASH_BUYS==='true'&&env.POCKET_BASE_STOCK_RECONCILIATION==='true'&&
  /^[a-f0-9]{64}$/.test(env.POCKET_STOCK_LOCATION_V1||'')&&!!env.PRIVATE_RPC_URL?.startsWith('https://')&&
  [env.POCKET_STOCKS_CDP_KEY_ID,env.POCKET_STOCKS_CDP_KEY_SECRET,env.POCKET_STOCKS_CDP_WALLET_SECRET].every(v=>!!v?.trim())&&
  env.POCKET_BASE_STOCK_WRAPPER?.toLowerCase()===pins.wrapper.toLowerCase()&&
  env.POCKET_BASE_STOCK_POLICY?.toLowerCase()===pins.policy.toLowerCase()
}
export function stockPurchaseRoute(env=process.env,init=managedPurchaseHandler){
 let task
 async function create(){
  const rpc=createPublicClient({chain:base,transport:http(env.PRIVATE_RPC_URL,{retryCount:0,timeout:6000})})
  const clock=()=>Math.floor(Date.now()/1000)
  const head=await rpc.getBlock({blockTag:'finalized'})
  const bytecode=await rpc.getCode({address:pins.wrapper,blockNumber:head.number})
  if(!bytecode||keccak256(bytecode)!==pins.codeHash)throw Error('Awaiting deployment')
  const runtime=bankGatewayRuntime
  return init({...pins,env,rpc,clock,report:stage=>console.warn('[stock-review]',stage),request:fetch,verify:verifiedPrivyUser,readLink:readCircleLink,
   query:queryDurablePostgres,consume:consumePocketPaymentApproval,quote:amount=>quoteNvidia(rpc,amount),
   eligible:async(owner,symbol,side)=>!!owner?.trim()&&side==='buy'&&symbol==='NVDAc'&&configured(env)&&
    runtime().ready&&await stockStatus(symbol,baseStocks.NVDAc)==='active',
   policy:async(_id,wallet,symbol)=>symbol==='NVDAc'&&!!wallet&&runtime().ready&&configured(env),
   identity:async(owner,chain,userToken)=>{
    if(!['base','arc'].includes(chain))throw Error('Unsupported wallet')
    const link=await readCircleLink(circleLinkKey(owner,chain,'payment'))
    if(!link||link.privyUserId!==owner||link.chain!==chain)throw Error('Wallet unavailable')
    const {readCircleUserWallet}=await import('../circle-solana-email.ts')
    const wallet=await readCircleUserWallet(userToken,chain,link.circleWalletId)
    if(!isAddressEqual(wallet.address,link.circleWalletAddress))throw Error('Wallet changed')
    return {link,wallet,client:chain==='base'?rpc:runtime().clients.arc}
   }})
 }
 return async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store')
  if(!configured(env))return res.status(503).json({state:'unavailable'})
  try{
   task??=create().catch(e=>{task=undefined;throw e})
   return await (await task)(req,res)
  }catch{return res.status(503).json({state:'unavailable'})}
 }
}

// Recover a delivered purchase even if the phone closed after approval.
export async function attachCashDelivery(row,journal=bankGatewayRuntime().journal,orders=cashStockOrders(queryDurablePostgres),save=cashStockEvent){
 const m=row.metadata
 if(row.action!=='wallet.base-stock'||row.status!=='started'||m?.funding!=='gateway-stock'||m.txHash||
    m.cashWrapper?.toLowerCase()!==pins.wrapper.toLowerCase()||!row.ownerId||!/^base-stock:[a-f0-9-]{36}$/.test(row.idempotencyKey))return false
 const orderId=row.idempotencyKey.slice(11),owner=row.ownerId
 const found=await journal.lookup(owner,'stock-direct:'+orderId)
 if(found?.state!=='funded'||found.transactions?.length!==1)return false
 const saved=await orders.read(owner,orderId)
 if(saved?.owner!==owner||saved.transferHash!==m.cashOrderId)return false
 return save({owner,orderId,metadata:m,txHash:found.transactions[0]})
}
