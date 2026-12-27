import type {Request,Response} from 'express'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {marketView} from './polymarket-board.js'

export default async function polymarketMarkets(req:Request,res:Response){
  res.setHeader('Cache-Control','private, no-store')
  try{
    await verifiedPrivyUser(req)
    return res.json(await marketView(req.query))
  }catch(e){
    const status=Number((e as {status?:number})?.status)
    return res.status([400,401,403,409].includes(status)?status:503)
      .json({error:status===409?'Market closed.':'Markets unavailable.'})
  }
}
