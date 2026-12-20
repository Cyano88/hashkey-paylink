import {cashPurchaseMetadata,readCashPurchase} from '../../api/pocket/base-stock-cash-proof.mjs'
export {stockOrderId} from '../../api/pocket/base-stock-cash-proof.mjs'
export async function readPurchase(rpc,hash,quote){
 return readCashPurchase(rpc,hash,cashPurchaseMetadata(quote),quote.wrapper)
}
