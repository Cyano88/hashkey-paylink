import {parseUnits} from 'viem'
import {stockDeliveryKey,stockFundingStatus} from './pocketStockFunding'
import type {PocketOperation} from './pocketOperationRecovery'

const transfer='0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
type Receipt={transactionHash:string;status:string;blockNumber:bigint;blockHash:string;logs:readonly {address:string;topics:readonly string[];data:string;removed?:boolean}[]}
export function matchesStockDelivery(p:PocketOperation['pending'],receipt:Receipt,token:string,safe:bigint){
 if(!stockDeliveryKey(p)||receipt.status!=='success'||receipt.blockNumber>safe||receipt.transactionHash.toLowerCase()!==p.destinationTxHash.toLowerCase())return false
 const recipient='0x'+p.quote.destinationAddress.slice(2).toLowerCase().padStart(64,'0')
 const credits=receipt.logs.filter(l=>!l.removed&&l.address.toLowerCase()===token.toLowerCase()&&l.topics.length===3&&l.topics[0]===transfer&&l.topics[2]?.toLowerCase()===recipient)
 return credits.length===1&&/^0x[0-9a-f]{64}$/i.test(credits[0].data)&&BigInt(credits[0].data)>0n&&BigInt(credits[0].data)===parseUnits(p.amountOut,6)
}

// Only confirm the displayed credit. Provider settlement continues independently.
export async function verifyStockDelivery(record:PocketOperation){
 const p=record.pending
 const key=stockDeliveryKey(p)
 if(!key||record.state!=='processing'||stockFundingStatus({...p,deliveryConfirmed:true},record.state)!=='completed')return ''
 const {stockClient,stockUsdc,pocketXLayer}=await import('./pocketXStocksWallet')
 if(await stockClient.getChainId()!==pocketXLayer.id)return ''
 const receipt=await stockClient.getTransactionReceipt({hash:p.destinationTxHash})
 const safe=await stockClient.getBlock({blockTag:'safe'})
 if(!matchesStockDelivery(p,receipt,stockUsdc.address,safe.number))return ''
 const canonical=await stockClient.getBlock({blockNumber:receipt.blockNumber})
 return canonical.hash===receipt.blockHash?key:''
}
