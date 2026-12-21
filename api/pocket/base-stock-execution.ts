import {stockOrders,type Controls} from './base-stock-orders.js'
import {baseStocks} from './base-stock-assets.js'
import {stockStatus} from './base-stock-registry.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {createSalePreview,createBuyPreview} from './base-stock-sell-preview.js'

export function salesEnabled(env:NodeJS.ProcessEnv){
  return env.POCKET_BASE_STOCK_SALES==='true'&&env.POCKET_BASE_STOCK_RECONCILIATION==='true'&&
    /^[a-f0-9]{64}$/.test(env.POCKET_STOCK_LOCATION_V1||'')&&!!env.POCKET_STOCKS_CDP_KEY_ID&&!!env.POCKET_STOCKS_CDP_KEY_SECRET
}

export function walletBuysEnabled(env:NodeJS.ProcessEnv){
  return salesEnabled(env)&&env.POCKET_BASE_STOCK_WALLET_BUYS==='true'
}

export function saleControls(env:NodeJS.ProcessEnv,consume=consumePocketPaymentApproval,status=stockStatus){
  const eligible:Controls['eligible']=async(owner,symbol,side)=>{
    if(!salesEnabled(env)||!owner.trim()||(side!=='sell'&&!(side==='buy'&&walletBuysEnabled(env)))||typeof symbol!=='string'||!Object.hasOwn(baseStocks,symbol))return false
    return await status(symbol,baseStocks[symbol])==='active'
  }
  const authorize:Controls['authorize']=async(owner,saved,req)=>{
    const token=req.get('x-pocket-payment-approval')
    return (saved.side==='sell'||walletBuysEnabled(env))&&saved.owner===owner&&saved.orderId===req.body.orderId&&
      typeof token==='string'&&await consume(token,owner)
  }
  const step:Controls['step']=async(saved,session,services)=>{
    if((saved.side!=='sell'&&!walletBuysEnabled(env))||!salesEnabled(env))throw Error('Sale unavailable')
    const {directSale}=await import('./base-stock-direct-sale.js')
    return directSale(saved,session,services)
  }
  // A Base wallet balance is never evidence of a Pocket Cash delivery.
  return {eligible,authorize,step,funded:async()=>false}
}

export function baseStockSales(env:NodeJS.ProcessEnv){
  const controls=saleControls(env)
  const orders=stockOrders(controls)
  return {
    buyPreview:createBuyPreview(controls.eligible,undefined,undefined,orders),
    preview:createSalePreview(controls.eligible,undefined,undefined,orders),
    order:orders.handle
  }
}
