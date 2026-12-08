import {BASE_STABLECOINS} from '../../lib/baseStablecoins'
import {POCKET_EURC} from './pocketEurc'
// Cash conversion eligibility is separate from checkout/payment eligibility.
export const BASE_CASH_ASSETS={...BASE_STABLECOINS,EURC:POCKET_EURC.base} as const
export type CashInputAsset='USDT'|'EURC'
export const isCashInputAsset=(value:unknown):value is CashInputAsset=>value==='USDT'||value==='EURC'
