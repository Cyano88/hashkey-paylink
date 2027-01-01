import {EVM_PLATFORM_TREASURY} from '../../src/lib/platformFees.js'
import {createPublicClient,http} from 'viem'
import {base} from 'viem/chains'
import {commitBaseStockCheck,type StockReview,type CirclePocketActionRecord} from '../circle-pocket-action-journal.js'
import {includedStockFill,baseStockOperation,checkBasePurchase,checkBaseSale} from './base-stock-sale-proof.js'
import {baseStocks} from './base-stock-assets.js'

type Reader=Parameters<typeof checkBaseSale>[1]
function baseReader():Reader{
 const rpc=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{timeout:5500,retryCount:0})})
 return {getChainId:()=>rpc.getChainId(),getTransactionReceipt:q=>rpc.getTransactionReceipt(q),getBlock:q=>rpc.getBlock(q)}
}

// Check a prior fill against current canonical chain data, independently of
// presentation and final settlement. Never mark a transaction complete here.
export async function verifyIncludedTrade(row:CirclePocketActionRecord,reader:Reader=baseReader()){
 const m=row.metadata
 if(row.action!=='wallet.base-stock'||row.status!=='submitted'||m?.network!=='base'||m.funding==='gateway-stock'||
    !['buy','sell'].includes(m.side)||!m.walletAddress||!m.stockAddress||!m.challengeId||
    baseStocks[m.symbol]?.address!==m.stockAddress.toLowerCase()||
    ![m.txHash,m.userOpHash,m.executionBlock].every(h=>/^0x[0-9a-f]{64}$/i.test(h)))return false
 const common={wallet:m.walletAddress,stock:m.stockAddress,txHash:m.txHash,userOpHash:m.userOpHash,inputUnits:m.inputUnits}
 const order=m.side==='buy'?{...common,minimumStockUnits:m.minimumOutputUnits,feeTreasury:m.feeTreasury}
   :{...common,minimumUsdcUnits:m.minimumOutputUnits}
 if(m.side==='buy'&&m.feeTreasury!==EVM_PLATFORM_TREASURY)return false
 const [chain,receipt]=await Promise.all([reader.getChainId(),reader.getTransactionReceipt({hash:m.txHash as `0x${string}`})])
 if(chain!==8453||receipt.blockHash!==m.executionBlock||receipt.transactionHash!==m.txHash)return false
 const fill=await includedStockFill(order,receipt,reader,chain)
 return !!fill&&fill.executedAt===m.executedAt&&fill.executionStock===m.executionStock&&
   fill.executionUsdc===m.executionUsdc&&fill.executionFee===m.executionFee
}

// Reconcile only an already submitted Circle operation. No signing, funding or resubmission.
export async function reconcileBaseStock(row:CirclePocketActionRecord,deps:{wrapper?:string;reader?:Reader;commit?:typeof commitBaseStockCheck;now?:number}={}){
 const m=row.metadata,now=deps.now??Date.now()
 if(row.action!=='wallet.base-stock'||row.status!=='submitted'||!row.ownerId||m?.network!=='base'||
   !['buy','sell'].includes(m.side)||!m.walletAddress||!m.stockAddress||
   baseStocks[m.symbol]?.address!==m.stockAddress.toLowerCase()||
   ![m.txHash,m.funding==='gateway-stock'?m.cashOrderId:m.userOpHash].every(h=>/^0x[0-9a-f]{64}$/i.test(h))||
   ![m.inputUnits,m.minimumOutputUnits].every(v=>/^[1-9]\d{0,35}$/.test(v))||
   (m.funding==='gateway-stock'?m.side!=='buy':m.side==='buy'&&!m.feeTreasury))return 'review'
 if(Number(m.nextStockCheck)>now)return 'unchanged'
 const reader=deps.reader??baseReader()
 if(m.funding==='gateway-stock'){
   const wrapper=deps.wrapper??process.env.POCKET_BASE_STOCK_WRAPPER
   const commit=deps.commit??commitBaseStockCheck
   let fill
   try{
     const {readCashPurchase}=await import('./base-stock-cash-proof.mjs')
     if(wrapper)fill=await readCashPurchase(reader,m.txHash,m,wrapper)
   }catch{ /* Missing or inconsistent evidence must never trigger another debit. */ }
   if(fill?.state!=='completed'||!fill.settledAt||!fill.received||!fill.fee)return commit(row,null,now)
   return commit(row,{filledStockUnits:fill.received,settledUsdcUnits:m.inputUnits,settledAt:fill.settledAt,platformFeeUsdcUnits:fill.fee},now)
 }
 const common={wallet:m.walletAddress,stock:m.stockAddress,txHash:m.txHash,userOpHash:m.userOpHash,inputUnits:m.inputUnits}
 let observation:Awaited<ReturnType<typeof includedStockFill>>|null
 const observe=(x:typeof observation)=>{observation=x}
 const fill=m.side==='buy'
   ?await checkBasePurchase({...common,minimumStockUnits:m.minimumOutputUnits,feeTreasury:m.feeTreasury},reader,observe)
   :await checkBaseSale({...common,minimumUsdcUnits:m.minimumOutputUnits},reader,observe)
 const commit=deps.commit??commitBaseStockCheck
 if(fill.state==='unverified'||!fill.settledAt){
   return commit(row,null,now,observation)
 }
 return commit(row,{filledStockUnits:fill.filledStockUnits,settledUsdcUnits:fill.settledUsdcUnits,settledAt:fill.settledAt,
   platformFeeUsdcUnits:fill.side==='buy'?fill.platformFeeUsdcUnits:'0'},now)
}

export async function correlateStockChallenge(saved:StockReview,userToken:string){
 const {readCircleEvmChallenge}=await import('../circle-solana-email.js')
 if(!saved.executionChallengeId)return {state:'pending'} as const
 const result=await readCircleEvmChallenge({stockCheck:true,chain:'base',userToken,walletId:saved.walletId,
   walletAddress:saved.expected.taker,challengeId:saved.executionChallengeId})
 if(result.status==='failed'&&'stockFailure' in result&&result.stockFailure)return {state:'failed'} as const
 if(result.status==='awaiting_approval')return {state:'awaiting'} as const
 if(result.status==='failed'&&'notSubmitted' in result&&result.notSubmitted)return {state:'not-submitted'} as const
 if(!('txHash' in result)||!result.txHash||!/^0x[a-f0-9]{64}$/i.test(result.txHash))return {state:'pending'} as const
 const reader=baseReader()
 if(await reader.getChainId()!==8453)return {state:'pending'} as const
 const receipt=await reader.getTransactionReceipt({hash:result.txHash as `0x${string}`})
 if(receipt.transactionHash.toLowerCase()!==result.txHash.toLowerCase())return {state:'pending'} as const
 const userOpHash=baseStockOperation(receipt,saved.expected.taker)
 if(!userOpHash)return {state:'pending'} as const
 const common={wallet:saved.expected.taker,txHash:result.txHash,userOpHash,inputUnits:saved.inputUnits}
 const order=saved.side==='buy'
   ?{...common,stock:saved.expected.toToken,minimumStockUnits:saved.expected.minimumOutputUnits,feeTreasury:EVM_PLATFORM_TREASURY}
   :{...common,stock:saved.expected.fromToken,minimumUsdcUnits:saved.expected.minimumOutputUnits}
 const execution=baseStocks[saved.symbol]?.address===order.stock.toLowerCase()
   ?await includedStockFill(order,receipt,reader,8453).catch(()=>undefined):undefined
 return {state:'submitted',txHash:result.txHash,userOpHash,execution} as const
}
