import type {checkBaseSale} from './base-stock-sale-proof.js'
type Settlement={state:'completed';orderId:string;settledAt:string;received:string;fee:string;hash:string}
export function readCashPurchase(rpc:Parameters<typeof checkBaseSale>[1],hash:string,metadata:Record<string,string>,wrapper:string):
 Promise<Settlement|{state:'pending'|'reverted'}>
