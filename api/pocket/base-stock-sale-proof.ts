import {decodeEventLog,erc20Abi,isAddress,parseAbi,toEventSelector,zeroAddress,type TransactionReceipt} from 'viem'
import {entryPoint06Address,entryPoint07Address,entryPoint08Address} from 'viem/account-abstraction'
import catalogue from '../../src/pocket/lib/pocketBaseStocks.json' with {type:'json'}

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
const tokens=new Set(catalogue.map(row=>row.address))
const entries=new Set([entryPoint06Address,entryPoint07Address,entryPoint08Address].map(a=>a.toLowerCase()))
const eventAbi=parseAbi(['event UserOperationEvent(bytes32 indexed userOpHash,address indexed sender,address indexed paymaster,uint256 nonce,bool success,uint256 actualGasCost,uint256 actualGasUsed)'])
const operation=toEventSelector('UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)')
const start=toEventSelector('BeforeExecution()')
const transfer=toEventSelector('Transfer(address,address,uint256)')
const pending={state:'unverified'} as const

// Input must come from the stored order and a canonical Base receipt, never a client-supplied receipt.
// A verified swap proves Base USDC proceeds only. A Pocket Cash credit requires separate settlement.
export type StoredSale={wallet:string;stock:string;txHash:string;userOpHash:string;inputUnits:string;minimumUsdcUnits:string}
export type StoredPurchase=Omit<StoredSale,'minimumUsdcUnits'> & {minimumStockUnits:string;feeTreasury:string}
function inspectFill(sale:StoredSale|StoredPurchase,receipt:TransactionReceipt,chainId:number){
 const buy='minimumStockUnits' in sale
 const minimum=buy?sale.minimumStockUnits:sale.minimumUsdcUnits
 try{
  const wallet=sale.wallet.toLowerCase(),stock=sale.stock.toLowerCase(),entry=receipt.to?.toLowerCase()
  if(chainId!==8453||!entry||!entries.has(entry)||receipt.status!=='success'||!isAddress(wallet)||wallet===zeroAddress||
    !tokens.has(stock)||![sale.txHash,sale.userOpHash].every(x=>/^0x[0-9a-f]{64}$/i.test(x)&&BigInt(x)!==0n)||
    receipt.transactionHash.toLowerCase()!==sale.txHash.toLowerCase()||
    ![sale.inputUnits,minimum].every(x=>/^[1-9]\d{0,35}$/.test(x)))return pending
  let started=false,found=false,previous=-1
  let spent=0n,received=0n,feePaid=0n
  const expectedFee=buy?BigInt(sale.inputUnits)*30n/10000n:0n
  const treasury=buy?sale.feeTreasury.toLowerCase():''
  if(buy&&(!isAddress(treasury)||[wallet,stock,usdc,zeroAddress,entry].includes(treasury)))return pending
  for(const log of receipt.logs){
   if(log.removed||log.transactionHash!==receipt.transactionHash||log.blockHash!==receipt.blockHash||
     !Number.isSafeInteger(log.logIndex)||log.logIndex<=previous)return pending
   previous=log.logIndex
   const address=log.address.toLowerCase(),topic=log.topics[0]
   if(address===entry&&topic===start){
    if(started)return pending
    started=true
    continue
   }
   if(!started)continue
   if(address===entry&&topic===operation){
    const {args}=decodeEventLog({abi:eventAbi,topics:log.topics,data:log.data,strict:true})
    if(args.userOpHash.toLowerCase()===sale.userOpHash.toLowerCase()){
     if(found||args.sender.toLowerCase()!==wallet||!args.success||spent!==BigInt(sale.inputUnits)||
       feePaid!==expectedFee||received<BigInt(minimum))return pending
     found=true
    }else if(args.sender.toLowerCase()===wallet)return pending
    if(!found){spent=0n;received=0n;feePaid=0n}
    continue
   }
   if(found||topic!==transfer||(address!==stock&&address!==usdc))continue
   const {args}=decodeEventLog({abi:erc20Abi,eventName:'Transfer',topics:log.topics,data:log.data,strict:true})
   const from=args.from.toLowerCase(),to=args.to.toLowerCase()
   if(from!==wallet&&to!==wallet)continue
   if(from===to||from===zeroAddress||to===zeroAddress)return pending
   if(address===(buy?usdc:stock)&&from===wallet){
    spent+=args.value
    if(buy&&to===treasury)feePaid+=args.value
   }
   else if(address===(buy?stock:usdc)&&to===wallet)received+=args.value
   else return pending
  }
  if(!found)return pending
  if(buy)return {state:'base-purchase-verified',side:'buy',network:'base',walletAddress:wallet,stockAddress:stock,
    txHash:receipt.transactionHash,userOpHash:sale.userOpHash,filledStockUnits:String(received),
    settledUsdcUnits:String(spent),platformFeeUsdcUnits:String(feePaid)} as const
  return {state:'base-proceeds-verified',side:'sell',network:'base',walletAddress:wallet,stockAddress:stock,
    txHash:receipt.transactionHash,userOpHash:sale.userOpHash,filledStockUnits:String(spent),settledUsdcUnits:String(received)} as const
 }catch{return pending}
}

export function inspectBaseSale(sale:StoredSale,receipt:TransactionReceipt,chainId:number){
 const proof=inspectFill(sale,receipt,chainId)
 return proof.state==='base-proceeds-verified'?proof:pending
}
export function inspectBasePurchase(order:StoredPurchase,receipt:TransactionReceipt,chainId:number){
 const proof=inspectFill(order,receipt,chainId)
 return proof.state==='base-purchase-verified'?proof:pending
}
type ReceiptReader={
 getChainId():Promise<number>
 getTransactionReceipt(input:{hash:`0x${string}`}):Promise<TransactionReceipt>
 getBlock(input:{blockTag:'finalized'}|{blockNumber:bigint}):Promise<{number:bigint|null;hash:string|null;timestamp?:bigint}>
}
// For displaying a fill only. Settlement still requires the finalized head below.
export async function includedStockFill(sale:StoredSale|StoredPurchase,receipt:TransactionReceipt,client:ReceiptReader,chainId:number){
 return readExecution(inspectFill(sale,receipt,chainId),receipt,client)
}
async function readExecution(proof:ReturnType<typeof inspectFill>,receipt:TransactionReceipt,client:ReceiptReader){
 if(proof.state==='unverified')return
 const block=await client.getBlock({blockNumber:receipt.blockNumber})
 if(block.number!==receipt.blockNumber||!block.hash||block.hash!==receipt.blockHash||!block.timestamp)return
 const executedAt=String(block.timestamp*1000n)
 if(!/^\d{13}$/.test(executedAt))return
 return {executedAt,executionBlock:block.hash,executionStock:proof.filledStockUnits,executionUsdc:proof.settledUsdcUnits,
   executionFee:proof.side==='buy'?proof.platformFeeUsdcUnits:'0'}
}
type ObserveFill=(execution:Awaited<ReturnType<typeof includedStockFill>>|null)=>void
async function canonical(sale:StoredSale|StoredPurchase,client:ReceiptReader,observe?:ObserveFill){
 try{
  if(!/^0x[0-9a-f]{64}$/i.test(sale.txHash)||await client.getChainId()!==8453)return pending
  const receipt=await client.getTransactionReceipt({hash:sale.txHash as `0x${string}`})
  const proof=inspectFill(sale,receipt,8453)
  if(proof.state==='unverified'){observe?.(null);return pending}
  let included
  if(observe){
    included=await readExecution(proof,receipt,client)
    observe(included??null)
    if(!included)return pending
  }
  const head=await client.getBlock({blockTag:'finalized'})
  if(head.number===null||receipt.blockNumber>head.number)return pending
  if(included)return {...proof,settledAt:included.executedAt}
  const block=await client.getBlock({blockNumber:receipt.blockNumber})
  if(block.number!==receipt.blockNumber||!block.hash||block.hash!==receipt.blockHash)return pending
  const settledAt=block.timestamp&&block.timestamp>0n?String(block.timestamp*1000n):undefined
  return settledAt&&settledAt.length<=14?{...proof,settledAt}:pending
 }catch(error){
  if((error as {name?:string})?.name==='TransactionReceiptNotFoundError')observe?.(null)
  return pending
 }
}

export async function checkBaseSale(sale:StoredSale,client:ReceiptReader,observe?:ObserveFill){
 const proof=await canonical(sale,client,observe)
 return proof.state==='base-proceeds-verified'?proof:pending
}
export async function checkBasePurchase(order:StoredPurchase,client:ReceiptReader,observe?:ObserveFill){
 const proof=await canonical(order,client,observe)
 return proof.state==='base-purchase-verified'?proof:pending
}

// Only resolve an operation inside a transaction already correlated by Circle.
export function baseStockOperation(receipt:TransactionReceipt,wallet:string){
 const entry=receipt.to?.toLowerCase()
 if(!entry||!entries.has(entry)||receipt.status!=='success')return null
 const ids=[]
 for(const log of receipt.logs){
  if(log.address.toLowerCase()!==entry||log.topics[0]!==operation)continue
  if(log.removed||log.transactionHash!==receipt.transactionHash||log.blockHash!==receipt.blockHash)return null
  const {args}=decodeEventLog({abi:eventAbi,topics:log.topics,data:log.data,strict:true})
  if(args.sender.toLowerCase()===wallet.toLowerCase())ids.push(args.success?args.userOpHash:null)
 }
 return ids.length===1?ids[0]:null
}
