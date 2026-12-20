import type {Request,Response} from 'express'
import type {CirclePocketActionRecord} from '../circle-pocket-action-journal.js'

export function configured(env:NodeJS.ProcessEnv):boolean
export function stockPurchaseRoute(env?:NodeJS.ProcessEnv):(req:Request,res:Response)=>Promise<unknown>
export function attachCashDelivery(row:CirclePocketActionRecord):Promise<boolean>
