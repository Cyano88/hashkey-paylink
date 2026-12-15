import {stockUsdc} from './pocketXStocksWallet'
import type {StockSwapQuote} from './pocketXStocksSwap'

/** For the Stocks order flow only. Conversion and merchant checkout have separate pairs. */
export function assertStockSettlement(quote:StockSwapQuote,side:'buy'|'sell'|'swap',stock:string){
 const usdc=stockUsdc.address.toLowerCase()
 const asset=stock.toLowerCase()
 const input=quote?.tokenIn?.address?.toLowerCase()
 const output=quote?.tokenOut?.address?.toLowerCase()
 const buy=side==='buy'
 if(quote?.chainId!==196||side==='swap'||asset===usdc||
    input!==(buy?usdc:asset)||output!==(buy?asset:usdc)||
    (buy?quote.decimalsIn:quote.decimalsOut)!==6||
    (buy?quote.tokenIn:quote.tokenOut).symbol!=='USDC')
   throw Error('This quote does not match your USDC stock order. Review a new price.')
}
