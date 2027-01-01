import type {Request,Response} from 'express'
import {marketIdentity} from './polymarket-cash.js'
import {createFunding} from './polymarket-funding.js'

const defaults={
  ...marketIdentity,
  enabled:()=>marketIdentity.enabled()&&process.env.POCKET_POLYMARKET_RECEIPTS==='true',
  progress:createFunding().progress,
}
export function createProgressHandler(overrides:Partial<typeof defaults>={}){
  const d={...defaults,...overrides}
  return async(req:Request,res:Response)=>{
    res.setHeader('Cache-Control','no-store')
    if(!d.enabled())return res.sendStatus(404)
    if(req.method!=='GET')return res.sendStatus(405)
    if(Object.keys(req.query).length)return res.sendStatus(400)
    const id=await d.identity(req).catch(()=>'')
    if(!id)return res.sendStatus(401)
    try{
      const market=await d.deriveMarketWallet(await d.marketOwner(id))
      const state=await d.progress(id,market)
      return res.json({ok:true,...state})
    }catch{
      return res.status(503).json({ok:false})
    }
  }
}
export default createProgressHandler()