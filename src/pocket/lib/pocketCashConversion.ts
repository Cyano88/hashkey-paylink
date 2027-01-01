import {isCashInputAsset,type CashInputAsset} from './pocketCashAssets'
import type {PocketActivityRow} from '../models/pocketActivity'
export const cashConversionStorageKey=(owner:string)=>'pocket:cash-conversion:'+owner+':base'
export function hasSavedCashConversion(owner:string,storage:Pick<Storage,'getItem'>){
 const raw=storage.getItem(cashConversionStorageKey(owner))
 if(!raw)return false
 const value=JSON.parse(raw)
 if(!value?.quoteToken||!value.quote?.id||value.quote.network!=='base'||!isCashInputAsset(value.quote.tokenIn?.symbol)||value.quote.tokenOut?.symbol!=='USDC')throw Error('Cash funding details could not be restored. Check Activity before adding again.')
 return true
}
export const isCashConversion=(row:PocketActivityRow)=>row.source==='wallet-swap'&&row.chain==='base'&&isCashInputAsset(row.assetSymbol)&&row.eventId.startsWith('pocket-cash-conversion:')
export const isBaseCashTopUp=(row:PocketActivityRow)=>row.source==='wallet-swap'&&row.chain==='base'&&row.cashFunding===true&&(row.destination==='Cash balance'||row.destination==='USDC'||row.destinationAsset==='USDC')
export function settledCashCredit(row:PocketActivityRow){
 if(!isCashFunding(row)||!['completed','confirmed','successful'].includes(row.paycrestStatus||'')||row.destinationAsset!=='USDC'||!row.txHash)return
 const amount=row.cashReceivedAmount??row.receivedAmount
 return amount&&/^\d+(?:\.\d+)?$/.test(amount)&&Number.isFinite(Number(amount))&&Number(amount)>0?amount:undefined
}
export const isCashFunding=(row:PocketActivityRow)=>isBaseCashTopUp(row)||isCashConversion(row)||(row.source==='wallet-bridge'&&row.destination==='base'&&(row.cashFunding||row.activityLabel==='Cash funding'||row.bridge?.purpose==='cash'))
export function cashConversionActivity(p:{asset?:CashInputAsset;id:string;wallet:string;amount:string;amountOut?:string;fee?:string;txHash?:string;status:string;createdAt:number;updatedAt?:number}):PocketActivityRow{
 return {eventId:'pocket-cash-conversion:'+p.id,txHash:p.txHash||'',chain:'base',payer:p.wallet,amount:p.amount,assetSymbol:p.asset||'USDT',destinationAsset:'USDC',receivedAmount:p.amountOut,feeAmount:['completed','confirmed','successful'].includes(p.status)?p.fee:undefined,feeAsset:'USDC',memo:(p.asset||'USDT')+' to Cash',ts:p.createdAt,statusUpdatedAt:p.updatedAt,source:'wallet-swap',contextLabel:p.amount+' '+(p.asset||'USDT')+' to '+(p.amountOut?p.amountOut+' ':'')+'USDC',settlementType:'wallet_swap',paycrestStatus:['started','submitted'].includes(p.status)?'processing':p.status,activityLabel:'Cash funding',destination:'Cash balance',direction:'out'}
}

export function savedCashInputAsset(owner:string,storage:Pick<Storage,'getItem'>):CashInputAsset{
 const raw=storage.getItem(cashConversionStorageKey(owner));if(!raw)return 'USDT'
 const value=JSON.parse(raw);return value?.quote?.tokenIn?.symbol==='EURC'?'EURC':'USDT'
}
