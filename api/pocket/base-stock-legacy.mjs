import {queryDurablePostgres} from '../render-durable-store.ts'
import {bankGatewayRuntime} from './gateway-review.ts'
import {cashStockEvent} from '../circle-pocket-action-journal.ts'
const pins={wrapper:'0x0BF819a2bdB78f059937Ee3C3e6498473dcdeABE'}
const legacy={async read(owner,id){
 const r=await queryDurablePostgres('SELECT transfer_hash FROM pocket_stock_cash_reviews_v1 WHERE owner=$1 AND id=$2',[owner,id])
 return {owner,transferHash:r.rows[0]?.transfer_hash}
}}

// Recover a delivered purchase even if the phone closed after approval.
export async function attachCashDelivery(row,journal=bankGatewayRuntime().journal,orders=legacy,save=cashStockEvent){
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
