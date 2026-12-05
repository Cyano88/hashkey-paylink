import type {Request, Response} from 'express'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {cryptoMarketCards, worldRecentActivity, worldOpenPositionValue, currentBitcoinMarket, inspectBitcoinOrder} from './world-predictions.js'

export async function worldPreview(query: Request['query']) {
  const series=query.series??'WXBTC60M'
  if(typeof series!=='string')throw Object.assign(Error('Invalid market.'),{status:400})
  const market = await currentBitcoinMarket(series)
  if (query.side === undefined && query.units === undefined && query.ticker === undefined) {
    return {opensAt:market.opensAt, yesAsk:market.yesAsk,noAsk:market.noAsk,points:[], ticker: market.ticker, title: market.title, closesAt: market.closesAt, target: market.target, rules: market.rules}
  }
  if (query.ticker !== market.ticker) throw Object.assign(Error('This market closed. Open the next market.'), {status:409})
  if ((query.side !== 'up' && query.side !== 'down') || typeof query.units !== 'string' || !/^[1-9][0-9]{0,14}$/.test(query.units)) {
    throw Object.assign(Error('Enter a valid USDC amount and choose a side.'), {status:400})
  }
  const quote = await inspectBitcoinOrder(market, query.side, query.units)
  return {...quote, ticker: market.ticker, closesAt:market.closesAt}
}

export default async function worldPreviewHandler(req: Request,res: Response) {
  res.setHeader('Cache-Control','private, no-store')
  const owners = (process.env.POCKET_WORLD_PREVIEW_USERS || '').split(',').map(id=>id.trim()).filter(Boolean)
  if (!owners.length) return res.sendStatus(404)
  try {
    const owner = await verifiedPrivyUser(req)
    if (!owners.includes(owner.userId)) return res.sendStatus(404)
    if(req.query.view==='markets')return res.json({cards:await cryptoMarketCards()})
    if(req.query.view==='positions'||req.query.view==='activity'){
      const wallet=req.query.wallet
      if(typeof wallet!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))return res.sendStatus(400)
      return res.json(await (req.query.view==='activity'?worldRecentActivity(wallet):worldOpenPositionValue(wallet)))
    }
    return res.json(await worldPreview(req.query))
  } catch(e) {
    const status = Number((e as {status?:number}).status)
    return res.status([400,401,403,409].includes(status)?status:503).json({error:status===409?'Market closed.':status===400?'Invalid preview.':'Preview unavailable.'})
  }
}
