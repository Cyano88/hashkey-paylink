import {isAddress,isHash,keccak256,padHex} from 'viem'
import {baseStocks} from './base-stock-assets.js'
import {cashPurchaseMetadata} from './base-stock-cash-proof.mjs'
import {cashStockEvent} from '../circle-pocket-action-journal.js'
import {linkedSources} from './gateway-unified.js'

// Internal adapter. The caller supplies a server-retained review after wallet approval.
// No HTTP handler can provide a contract address, approval, transfer spec or receipt here.
export async function reserveCashPurchase({owner,orderId,quote},{rpc,eligible,validate,env=process.env,links=linkedSources,save=cashStockEvent}){
 const wrapper=env.POCKET_BASE_STOCK_WRAPPER,expected=env.POCKET_BASE_STOCK_WRAPPER_CODE_HASH
 const snapshot=structuredClone(quote)
 if(!owner||snapshot?.order?.symbol!=='NVDAc'||!isAddress(wrapper)||!isHash(expected)||snapshot.wrapper!==wrapper||
    baseStocks[snapshot.order.symbol]?.address!==snapshot.stock.toLowerCase()||
    await eligible(owner,snapshot.order.symbol,'buy')!==true||await rpc.getChainId()!==8453)return null
 const code=await rpc.getCode({address:wrapper})
 if(!code||code==='0x'||keccak256(code)!==expected)return null
 const metadata=cashPurchaseMetadata(snapshot)
 const {base,sources}=await links(owner)
 if(!base||base.depositor.toLowerCase()!==metadata.walletAddress.toLowerCase()||
    !snapshot.specs.every(spec=>sources.some(source=>source.domain===spec.sourceDomain&&
      padHex(source.depositor).toLowerCase()===spec.sourceDepositor.toLowerCase())))return null
 if(await validate(owner,orderId,structuredClone(snapshot))!==true)return null
 const event={owner,orderId,metadata:{...metadata,walletId:base.id}}
 if(!await save(structuredClone(event)))return null
 return {recordSubmission:txHash=>save({...event,txHash})}
}
