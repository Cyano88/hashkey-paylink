import {formatPocketFiatAmount} from './pocketDisplayCurrency'
export const stockChangeTone=(n:number|null)=>n===null||n===0?'text-gray-500 dark:text-gray-400':n>0?'text-emerald-600 dark:text-emerald-400':'text-red-500'
const sign=(n:number)=>n>0?'+':n<0?'\u2212':''
export const stockChangePercent=(n:number)=>sign(n)+(Math.abs(n)>0&&Math.abs(n)<0.01?'<0.01':Math.abs(n).toFixed(2))+'%'
export const stockChangeAmount=(n:number)=>sign(n)+(Math.abs(n)>0&&Math.abs(n)<0.01?'<0.01 USD':formatPocketFiatAmount(Math.abs(n),'USD'))
