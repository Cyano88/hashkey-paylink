import {scheduledStockGifts} from './gifts/base-stock-mobile.js'
import {activeBaseCodeRoutes} from './gifts/index.js'
import {readStockCredits} from './base-stock-received.js'
import {stockWithdrawalsEnabled,readSentActivity} from './base-stock-withdrawal.js'
import {filledShares} from './base-stock-display.js'
import {stockDisplay} from './base-stock-display.js'
import {salesEnabled,walletBuysEnabled} from './base-stock-execution.js'
import type {Request,Response} from 'express'
import {coinbaseHoldings,coinbaseStockUnits,ratios} from './coinbase-stock-holdings.js'
import {formatUnits,parseUnits,isAddress,zeroAddress,type Address} from 'viem'
import {listCirclePocketActions,type CirclePocketActionRecord} from '../circle-pocket-action-journal.js'
import {verifiedPrivyUser} from '../local-currency-profile.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {buildStockBasis,stockUnrealizedPnl,type BasisNotice} from '../../src/pocket/lib/pocketStockPnl.js'
import {baseStocks} from './base-stock-assets.js'
import {readBaseStockPrices} from './base-stock-prices.js'

const assets=Object.entries(baseStocks).map(([symbol,stock])=>({symbol,...stock}))
const action='wallet.base-stock'
type Holding={asset:typeof assets[number];units:bigint;decimals:number;shares?:bigint}

export function cachedBaseHoldings<T>(read:(wallet:Address)=>Promise<T>,now=Date.now){
  const entries=new Map<string,{at:number;work:Promise<T>}>()
  return (wallet:Address)=>{
    const at=now(),entry=entries.get(wallet)
    if(entry&&at-entry.at<30000)return entry.work
    for(const [key,item] of entries)if(at-item.at>=30000)entries.delete(key)
    if(entries.size>=512)throw Error('Base portfolio busy')
    const work=read(wallet)
    entries.set(wallet,{at,work})
    work.catch(()=>{if(entries.get(wallet)?.work===work)entries.delete(wallet)})
    return work
  }
}

// Only finalized fills supply cost. Never infer a purchase price from an incoming token or swap quote.
async function transfersFor(owner:string,wallet:string,walletId:string){
 const [sent,received]=await Promise.all([readSentActivity(owner,wallet,walletId),readStockCredits(wallet)])
 return [...sent,...received]
}
type StockMovement=Awaited<ReturnType<typeof transfersFor>>[number]
function basisFor(owner:string,wallet:Address,rows:CirclePocketActionRecord[],moves:StockMovement[]){
  if(rows.length>=500)return null
  const notices:BasisNotice[]=[],costs:Record<string,string>={},seen=new Set<string>()
  for(const row of rows){
    const m=row.metadata
    if(row.ownerId!==owner||row.action!==action||row.status!=='completed'||m?.network!=='base'||m.walletAddress?.toLowerCase()!==wallet)continue
    const asset=assets.find(a=>a.address===m.stockAddress?.toLowerCase())
    const hash=m.txHash?.toLowerCase()
    if(!asset||!/^0x[a-f0-9]{64}$/.test(hash)||seen.has(hash)||!['buy','sell'].includes(m.side)||
      !/^[1-9]\d{0,35}$/.test(m.filledStockUnits)||!/^[1-9]\d{0,24}$/.test(m.settledUsdcUnits)||
      !/^[1-9]\d{0,14}$/.test(m.settledAt))return null
    seen.add(hash)
    const stock={symbol:asset.symbol,amount:formatUnits(BigInt(m.filledStockUnits),asset.decimals)}
    const cash={symbol:'USDC',amount:formatUnits(BigInt(m.settledUsdcUnits),6)}
    if(m.side==='buy')costs[hash]=cash.amount
    notices.push({id:row.id,at:Number(m.settledAt),hash,trade:m.side==='buy'?{input:cash,output:stock}:{input:stock,output:cash}})
  }
  for(const move of moves){
    const token=baseStocks[move.symbol]?.address
    if(!token||!move.quantity)continue
    notices.push({id:[move.txHash,move.symbol,move.sender].join(':'),at:move.at,hash:move.txHash,
      transfer:{token,symbol:move.symbol,amount:move.quantity,direction:move.direction}})
  }
  return {wallet,positions:buildStockBasis(notices,assets,costs)}
}

const readUnits=cachedBaseHoldings(coinbaseStockUnits)
function holdingsFor(wallet:Address,summary:boolean):Promise<Holding[]>{
  return coinbaseHoldings(wallet,readUnits,summary?async()=>new Map<string,bigint>():undefined)
}
const defaults={link:readCircleLink,holdings:holdingsFor,prices:readBaseStockPrices,actions:listCirclePocketActions,ratios}
async function portfolioLink(owner:string,d:typeof defaults){
  if(!owner)throw Error('Missing account')
  const link=await d.link(circleLinkKey(owner,'base','payment'))
  if(!link)return null
  if(link.privyUserId!==owner||link.chain!=='base'||link.purpose!=='payment'||link.circleBlockchain!=='BASE'||
    !link.circleWalletId||!isAddress(link.circleWalletAddress)||link.circleWalletAddress===zeroAddress)throw Error('Invalid Base wallet')
  return link
}

// Display verified fills while final settlement runs. Share equivalents use the same current corporate-action metadata as Holdings.
export async function baseTradeActivity(owner:string,deps:Partial<typeof defaults>={},includeTransfers=false){
  const d={...defaults,...deps}
  const link=await portfolioLink(owner,d)
  if(!link)return {trades:[]}
  const wallet=link.circleWalletAddress.toLowerCase()
  const rows=await d.actions(owner,500,action,false)
  const seen=new Set<string>()
  const trades:{symbol:string;side:string;amount:string;at:number;quantity:string;fee:string|null;txHash:string;shares:string|null}[]=[]
  for(const row of rows){
    const m=stockDisplay(row)
    if(row.ownerId!==owner||row.action!==action||m?.network!=='base'||
      m.walletId!==link.circleWalletId||m.walletAddress?.toLowerCase()!==wallet||
      !assets.some(asset=>asset.symbol===m.symbol&&asset.address===m.stockAddress?.toLowerCase())||
      !['buy','sell'].includes(m.side)||!/^0x[a-f0-9]{64}$/i.test(m.txHash)||
      !/^[1-9]\d{0,35}$/.test(m.filledStockUnits)||!/^[1-9]\d{0,24}$/.test(m.settledUsdcUnits)||
      !/^[1-9]\d{12}$/.test(m.settledAt))continue
    const hash=m.txHash.toLowerCase()
    if(seen.has(hash))continue
    seen.add(hash)
    const asset=baseStocks[m.symbol]
    const fee=/^(0|[1-9]\d{0,24})$/.test(m.platformFeeUsdcUnits)?formatUnits(BigInt(m.platformFeeUsdcUnits),6):null
    trades.push({symbol:m.symbol,side:m.side,amount:formatUnits(BigInt(m.settledUsdcUnits),6),at:Number(m.settledAt),
      quantity:formatUnits(BigInt(m.filledStockUnits),asset.decimals),fee,txHash:hash,shares:filledShares(m)?formatUnits(BigInt(filledShares(m)!),8):null})
  }
  if(trades.length){
    const marks=await d.ratios().catch(()=>new Map<string,bigint>())
    for(const trade of trades){
      if(trade.shares)continue
      const asset=baseStocks[trade.symbol],ratio=marks.get(asset.address)
      if(!ratio||ratio<=0n)continue
      const units=parseUnits(trade.quantity,asset.decimals)*ratio/10n**18n
      if(units>0n)trade.shares=formatUnits(units,asset.decimals)
    }
  }
  return {trades:trades.sort((a,b)=>b.at-a.at),...(includeTransfers?{transfers:await transfersFor(owner,wallet,link.circleWalletId)}:{})}
}

export async function baseStockPortfolio(owner:string,deps:Partial<typeof defaults>={},summary=false,readMoves:typeof transfersFor=transfersFor){
  const d={...defaults,...deps}
  const link=await portfolioLink(owner,d)
  if(!link)return {state:'unlinked'} as const
  const wallet=link.circleWalletAddress.toLowerCase() as Address
  const holdings=await d.holdings(wallet,summary)
  const held=holdings.map(h=>h.asset.address)
  if(summary){
    if(!holdings.length)return {state:'empty'} as const
    const {display}=await d.prices(held)
    const positions=holdings.map(({asset,units,decimals})=>{
      const mark=display[asset.address]
      if(!mark)throw Error('Stock valuation unavailable')
      return {symbol:asset.symbol,usd:Number(formatUnits(units,decimals))*mark.usd}
    })
    return {state:'ready',positions,valueUsd:positions.reduce((sum,p)=>sum+p.usd,0)} as const
  }
  // A full sale can empty the wallet before its submitted transaction settles.
  const journal=d.actions(owner,500,action,!holdings.length).catch(()=>null)
  const recoverable=(rows:Awaited<typeof journal>)=>(rows??[]).flatMap(row=>{
    const m=row.metadata
    if(stockDisplay(row)||row.ownerId!==owner||row.action!==action||!['started','submitted'].includes(row.status)||
       m?.network!=='base'||(m.side!=='sell'&&(m.side!=='buy'||m.funding==='gateway-stock'))||m.walletId!==link.circleWalletId||
       m.walletAddress?.toLowerCase()!==wallet||
       !assets.some(a=>a.symbol===m.symbol&&a.address===m.stockAddress?.toLowerCase())||
       !/^base-stock:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.idempotencyKey))return []
    return [{orderId:row.idempotencyKey.slice('base-stock:'.length),...(m.side==='buy'?{side:'buy'}:{}),symbol:m.symbol}]
  })
  if(!holdings.length)return {state:'empty',pendingSales:recoverable(await journal)} as const
  const [prices,basis]=await Promise.all([
    d.prices(held).catch(():Awaited<ReturnType<typeof readBaseStockPrices>>=>({display:{},live:{},unavailable:holdings.map(h=>h.asset.address)})),
    Promise.all([journal,readMoves(owner,wallet,link.circleWalletId)]).then(([rows,moves])=>rows?basisFor(owner,wallet,rows,moves):null).catch(()=>null)
  ])
  const snapshot={complete:true,holdings}
  // Indicative only. Never change live marks, execution quotes or verified basis checks.
  const now=Date.now()
  const recent=Object.fromEntries(Object.entries(prices.display).filter(([,p])=>
    Number.isFinite(p.usd)&&p.usd>0&&p.lastTradeAt<=now&&now-p.lastTradeAt<86400000))
  function estimate(address?:string){
    const value=stockUnrealizedPnl(snapshot,basis,recent,address)
    return value&&!value.partial?value:null
  }
  const positions=holdings.map(({asset,units,decimals,shares})=>{
    const mark=prices.display[asset.address],quantity=formatUnits(units,decimals)
    return {symbol:asset.symbol,quantity,shares:shares==null?null:formatUnits(shares,decimals),usd:mark?Number(quantity)*mark.usd:null,
      lastTradeAt:mark?.lastTradeAt??null,live:!!prices.live[asset.address],
      estimatedPnl:prices.live[asset.address]?null:estimate(asset.address),
      pnl:stockUnrealizedPnl(snapshot,basis,prices.live,asset.address)}
  })
  return {state:'ready',pendingSales:recoverable(await journal),chainId:8453,source:'CoinGecko',positions,
    valueUsd:positions.every(p=>p.usd!==null)?positions.reduce((sum,p)=>sum+p.usd!,0):null,
    estimatedPnl:positions.some(p=>!p.live)?estimate():null,
    pnl:stockUnrealizedPnl(snapshot,basis,prices.live)} as const
}

export default async function handler(req:Request,res:Response){
  res.setHeader('Cache-Control','private, no-store')
  try{
    const {userId}=await verifiedPrivyUser(req)
    if(req.query?.view==='activity')return res.json(await baseTradeActivity(userId,{},true))
    const summary=req.query?.view==='balance'
    const portfolio=await baseStockPortfolio(userId,{},summary)
    if(summary)return res.json(portfolio)
    const walletBuys=portfolio.state!=='unlinked'&&walletBuysEnabled(process.env)
    return res.json({...portfolio,walletBuys,scheduledGifts:!!scheduledStockGifts()?.claim,stockCodes:!!activeBaseCodeRoutes(),withdrawalsEnabled:stockWithdrawalsEnabled(),salesEnabled:portfolio.state==='ready'&&salesEnabled(process.env)})
  }catch(error){
    const status=(error as {status?:number})?.status
    return res.status(status===401||status===403?status:503).json({error:'Base holdings unavailable.'})
  }
}
