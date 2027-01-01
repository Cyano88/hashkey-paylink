import {sharedAssetPrice} from './shared-asset-pricing.js'
import type {Request,Response} from 'express'
import {readCrossBridgePrices} from './cross-bridge-prices.js'

const networks={BNB:'bsc',ETH:'base',EURC:'base',SOL:'solana',OKB:'xlayer'} as const
type Symbol=keyof typeof networks
type Price={symbol:Symbol;usd:number;observedAt:number}

// Public display prices only. Never used to quote fees or authorize a transfer.
export function createSendDisplayPrice(read=readCrossBridgePrices,now=Date.now){
 const cache=new Map<Symbol,{until:number;request:Promise<Price>}>()
 return async(req:Request,res:Response)=>{
  const key=req.query.symbol
  if(typeof key!=='string'||!Object.hasOwn(networks,key))return res.status(400).json({ok:false})
  const symbol=key as Symbol
  if(read===readCrossBridgePrices&&['SOL','ETH','EURC'].includes(symbol)){
   try{
    const quote=await sharedAssetPrice(symbol)
    res.setHeader('Cache-Control','no-store')
    return res.json({symbol,...quote})
   }catch{
    res.setHeader('Cache-Control','no-store')
    return res.status(503).json({ok:false})
   }
  }
  let entry=cache.get(symbol)
  if(!entry||entry.until<=now()){
   const request=read(networks[symbol],symbol).then(({assetPrice})=>{
    const usd=Number(assetPrice.scaled8)/1e8,observedAt=assetPrice.observedAt
    if(!Number.isFinite(usd)||usd<=0||!Number.isSafeInteger(observedAt)||observedAt<now()-30000||observedAt>now()+5000)throw Error('Price unavailable')
    return {symbol,usd,observedAt}
   })
   entry={until:now()+25000,request}
   cache.set(symbol,entry)
  }
  try{
   const data=await entry.request
   res.setHeader('Cache-Control','public, max-age=5')
   return res.json(data)
  }catch{
   entry.until=Math.min(entry.until,now()+4000)
   res.setHeader('Cache-Control','no-store')
   return res.status(503).json({ok:false})
  }
 }
}
export default createSendDisplayPrice()
