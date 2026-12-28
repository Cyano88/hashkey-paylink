import {intervals} from './polymarket-board.js'
import type { Request, Response } from 'express'
import type { Address } from 'viem'
import { marketIdentity } from './polymarket-cash.js'

type View = 'current' | 'closed'
function numberOrNull(n:unknown) {
  if(n==null)return null
  if(typeof n!=='number'||!Number.isFinite(n))throw Error('Invalid position amount')
  return n
}
function label(s:unknown) {
  if(typeof s!=='string'||!s.trim()) throw Error('Missing position label')
  return s
}

export async function positions(wallet:Address,view:View,cursor:string,request=fetch) {
  const url=new URL('https://data-api.polymarket.com/v2/positions')
  url.searchParams.set('user',wallet)
  url.searchParams.set('limit','25')
  if(view==='closed')url.searchParams.set('status','CLOSED')
  if(cursor)url.searchParams.set('cursor',cursor)
  const signal=AbortSignal.timeout(7000)
  const read=()=>request(url,{signal,redirect:'error',cache:'no-store'})
  let response=await read()
  if([502,503,504].includes(response.status)&&!response.headers.has('retry-after')){
    await response.body?.cancel().catch(()=>{})
    await new Promise(resolve=>setTimeout(resolve,250))
    signal.throwIfAborted()
    response=await read()
  }
  if(!response.ok)throw Error('Positions unavailable')
  const {data,pagination}=await response.json()
  if(!Array.isArray(data)||typeof pagination?.has_more!=='boolean')throw Error('Invalid positions page')
  const next=pagination.has_more?pagination.next_cursor:null
  if(pagination.has_more&&(typeof next!=='string'||!next||next===cursor||next.length>4096))
    throw Error('Invalid positions cursor')
  const windows=intervals(Date.now())
  const items=data.map(row=>{
    if(typeof row?.proxy_wallet!=='string'||row.proxy_wallet.toLowerCase()!==wallet.toLowerCase()||
      typeof row.token_id!=='string'||!/^\d{1,78}$/.test(row.token_id)||
      typeof row.condition_id!=='string'||!/^0x[a-f0-9]{64}$/i.test(row.condition_id)||
      (view==='closed')!==(row.status==='CLOSED'))throw Error('Unexpected position')
    const live=view==='current'&&row.status==='OPEN'&&!row.redeemable&&row.current_size>0&&
      (row.outcome==='Up'||row.outcome==='Down')&&windows.find(w=>w.slug===row.slug)
    // This only identifies a candidate. Review binds the venue condition and
    // outcome token again and checks actual shares, liquidity and permissions.
    return {...(live?{marketTicker:live.ticker,closesAt:live.closesAt}:{}),token:row.token_id,condition:row.condition_id,title:label(row.title),outcome:label(row.outcome),
      status:label(row.status),shares:numberOrNull(row.current_size),value:numberOrNull(row.current_value),
      price:numberOrNull(row.current_price),averagePrice:numberOrNull(row.avg_price),
      realizedPnl:numberOrNull(row.realized_pnl),unrealizedPnl:numberOrNull(row.unrealized_pnl),
      totalPnl:numberOrNull(row.total_pnl)}
  })
  return {items,next}
}

export function createPositions(overrides:Partial<typeof marketIdentity & {positions:typeof positions}>={}) {
  // Portfolio reads remain available while legacy bridge quotes are disabled.
  const d={...marketIdentity,enabled:()=>marketIdentity.enabled()||process.env.POCKET_POLYMARKET_TRANSFERS==='true',positions,...overrides}
  return async(req:Request,res:Response)=>{
    res.setHeader('Cache-Control','no-store')
    if(!d.enabled())return res.sendStatus(404)
    if(req.method!=='GET')return res.sendStatus(405)
    const {view='current',cursor=''}=req.query
    if((view!=='current'&&view!=='closed')||typeof cursor!=='string'||cursor.length>4096||
      Object.keys(req.query).some(key=>!['view','cursor'].includes(key)))return res.sendStatus(400)
    const id=await d.identity(req).catch(()=>'')
    if(!id)return res.sendStatus(401)
    try {
      const market=await d.deriveMarketWallet(await d.marketOwner(id))
      const page=await d.positions(market,view,cursor)
      return res.json({ok:true,...page})
    }catch {
      return res.status(503).json({ok:false,error:'Could not load positions. Try again.'})
    }
  }
}
export default createPositions()
