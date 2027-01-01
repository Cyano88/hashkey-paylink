import {formatUnits,parseAbi,parseEventLogs,type Hex,type TransactionReceipt} from 'viem'
import {stockClient} from './pocketXStocksWallet'
// Reuse the receipt already verified by trade execution. Bounded, memory-only;
// never substitute a quote or a balance delta for transaction evidence.
const receipts=new Map<string,TransactionReceipt>()
export function rememberStockReceipt(receipt:TransactionReceipt){
 if(receipt.status!=='success')return
 if(receipts.size>=32)receipts.delete(receipts.keys().next().value!)
 receipts.set(receipt.transactionHash.toLowerCase(),receipt)
}
export async function readStockReceipt(hash:Hex){
 const cached=receipts.get(hash.toLowerCase())
 if(cached)return cached
 const receipt=await stockClient.getTransactionReceipt({hash})
 if(receipt.transactionHash.toLowerCase()!==hash.toLowerCase())throw Error('Transaction receipt changed.')
 rememberStockReceipt(receipt)
 return receipt
}

export function cachedStockReceived(hash:string,owner:string|undefined,token:string,decimals:number){
 const receipt=receipts.get(hash.toLowerCase())
 if(!receipt||!owner||!Number.isInteger(decimals)||decimals<0||decimals>36)return undefined
 const logs=parseEventLogs({abi:parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)']),logs:receipt.logs.filter(l=>l.address.toLowerCase()===token.toLowerCase())})
 const units=logs.reduce((n,l)=>n+(l.args.to.toLowerCase()===owner.toLowerCase()?l.args.value:0n)-(l.args.from.toLowerCase()===owner.toLowerCase()?l.args.value:0n),0n)
 return units>0n?formatUnits(units,decimals):undefined
}
