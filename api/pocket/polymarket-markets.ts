import {readDurableJson} from '../render-durable-store.js'
import {getAddress} from 'viem'
import type {Request,Response} from 'express'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {marketIdentity} from './polymarket-cash.js'
import {rowTrade} from './polymarket-trade-receipt.js'
import {excludePostedTrades,recentMarketActivity} from './polymarket-history.js'
import {marketView} from './polymarket-board.js'

export default async function polymarketMarkets(req:Request,res:Response){
  res.setHeader('Cache-Control','private, no-store')
  try{
    const owner=await verifiedPrivyUser(req)
    if(req.query.view==='balance'&&Object.keys(req.query).length===1){
      const wallet=await marketIdentity.deriveMarketWallet(await marketIdentity.marketOwner(owner.userId))
      const {marketBalance}=await import('./polymarket-balance.js')
      return res.json({provider:'polymarket',balanceUnits:await marketBalance(wallet)})
    }
    if(req.query.view==='activity'&&Object.keys(req.query).length===1){
      const {readMarketEvents}=await import('./polymarket-activity.js')
      const wallet=await marketIdentity.deriveMarketWallet(await marketIdentity.marketOwner(owner.userId))
      const [{rows},trades,outcomes]=await Promise.all([readMarketEvents(owner.userId),recentMarketActivity(wallet).catch(()=>null),
        readDurableJson('pocket:pm-outcomes:v1:'+getAddress(wallet)).catch(()=>undefined)])
      const items=rows.filter(row=>[row.payer,row.recipient].some(a=>a?.toLowerCase()===wallet.toLowerCase()))
      const posted=items.flatMap(r=>rowTrade(r)??[])
      return res.json({provider:'polymarket',outcomes,items:items.sort((a,b)=>b.ts-a.ts),trades:trades&&excludePostedTrades(trades,posted)})
    }
    return res.json(await marketView(req.query))
  }catch(e){
    const status=Number((e as {status?:number})?.status)
    return res.status([400,401,403,409].includes(status)?status:503)
      .json({error:status===409?'Market closed.':'Markets unavailable.'})
  }
}
