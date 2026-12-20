import {salesEnabled} from './base-stock-execution.js'
import type {Request,Response} from 'express'
import {base} from 'viem/chains'
import {createPublicClient,erc20Abi,parseAbi,formatUnits,http,isAddress,zeroAddress,type Address} from 'viem'
import {listCirclePocketActions,type CirclePocketActionRecord} from '../circle-pocket-action-journal.js'
import {verifiedPrivyUser} from '../local-currency-profile.js'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'
import {buildStockBasis,stockUnrealizedPnl,type BasisNotice} from '../../src/pocket/lib/pocketStockPnl.js'
import {baseStocks} from './base-stock-assets.js'
import {readBaseStockPrices} from './base-stock-prices.js'

const assets=Object.entries(baseStocks).map(([symbol,stock])=>({symbol,...stock}))
const action='wallet.base-stock'
type Holding={asset:typeof assets[number];units:bigint;decimals:number;shares?:bigint}

async function balances(wallet:Address):Promise<Holding[]>{
  const client=createPublicClient({chain:base,transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{timeout:5500,retryCount:0})})
  if(await client.getChainId()!==base.id)throw Error('Wrong stock network')
  const blockNumber=await client.getBlockNumber()
  const units=await client.multicall({blockNumber,batchSize:8192,allowFailure:false,contracts:assets.map(asset=>({
    address:asset.address as Address,abi:erc20Abi,functionName:'balanceOf' as const,args:[wallet] as const
  }))})
  const held=assets.flatMap((asset,i)=>units[i]>0n?[{asset,units:units[i],decimals:asset.decimals}]:[])
  if(!held.length)return []
  const ui=parseAbi(['function balanceOfUI(address account) view returns (uint256)'])
  const adjusted=await client.multicall({blockNumber,batchSize:8192,allowFailure:true,contracts:held.map(h=>({
    address:h.asset.address as Address,abi:ui,functionName:'balanceOfUI' as const,args:[wallet] as const
  }))})
  return held.map((h,i)=>({...h,shares:adjusted[i].result}))
}

export function cachedBaseHoldings(read=balances,now=Date.now){
  const entries=new Map<string,{at:number;work:Promise<Holding[]>}>()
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
function basisFor(owner:string,wallet:Address,rows:CirclePocketActionRecord[]){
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
  return {wallet,positions:buildStockBasis(notices,assets,costs)}
}

const defaults={link:readCircleLink,holdings:cachedBaseHoldings(),prices:readBaseStockPrices,actions:listCirclePocketActions}
export async function baseStockPortfolio(owner:string,deps:Partial<typeof defaults>={}){
  if(!owner)throw Error('Missing account')
  const d={...defaults,...deps}
  const link=await d.link(circleLinkKey(owner,'base','payment'))
  if(!link)return {state:'unlinked'} as const
  if(link.privyUserId!==owner||link.chain!=='base'||link.purpose!=='payment'||link.circleBlockchain!=='BASE'||
    !link.circleWalletId||!isAddress(link.circleWalletAddress)||link.circleWalletAddress===zeroAddress)throw Error('Invalid Base wallet')
  const wallet=link.circleWalletAddress.toLowerCase() as Address
  const holdings=await d.holdings(wallet)
  // A full sale can empty the wallet before its submitted transaction settles.
  const journal=d.actions(owner,500,action,!holdings.length).catch(()=>null)
  const recoverable=(rows:Awaited<typeof journal>)=>(rows??[]).flatMap(row=>{
    const m=row.metadata
    if(row.ownerId!==owner||row.action!==action||!['started','submitted'].includes(row.status)||
       m?.network!=='base'||m.side!=='sell'||m.walletId!==link.circleWalletId||
       m.walletAddress?.toLowerCase()!==wallet||
       !assets.some(a=>a.symbol===m.symbol&&a.address===m.stockAddress?.toLowerCase())||
       !/^base-stock:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.idempotencyKey))return []
    return [{orderId:row.idempotencyKey.slice('base-stock:'.length),symbol:m.symbol}]
  })
  if(!holdings.length)return {state:'empty',pendingSales:recoverable(await journal)} as const
  const [prices,basis]=await Promise.all([
    d.prices().catch(():Awaited<ReturnType<typeof readBaseStockPrices>>=>({display:{},live:{},unavailable:holdings.map(h=>h.asset.address)})),
    journal.then(rows=>rows?basisFor(owner,wallet,rows):null).catch(()=>null)
  ])
  const snapshot={complete:true,holdings}
  const positions=holdings.map(({asset,units,decimals,shares})=>{
    const mark=prices.display[asset.address],quantity=formatUnits(units,decimals)
    return {symbol:asset.symbol,quantity,shares:shares==null?null:formatUnits(shares,decimals),usd:mark?Number(quantity)*mark.usd:null,
      lastTradeAt:mark?.lastTradeAt??null,live:!!prices.live[asset.address],
      pnl:stockUnrealizedPnl(snapshot,basis,prices.live,asset.address)}
  })
  return {state:'ready',pendingSales:recoverable(await journal),chainId:8453,source:'CoinGecko',positions,
    valueUsd:positions.every(p=>p.usd!==null)?positions.reduce((sum,p)=>sum+p.usd!,0):null,
    pnl:stockUnrealizedPnl(snapshot,basis,prices.live)} as const
}

export default async function handler(req:Request,res:Response){
  res.setHeader('Cache-Control','private, no-store')
  try{
    const {userId}=await verifiedPrivyUser(req)
    const portfolio=await baseStockPortfolio(userId)
    const cashBuys=portfolio.state!=='unlinked'&&process.env.POCKET_BASE_STOCK_CASH_BUYS==='true'&&
      await import('./base-stock-single-route.mjs').then(m=>m.configured(process.env)).catch(()=>false)
    return res.json({...portfolio,cashBuys,salesEnabled:portfolio.state==='ready'&&salesEnabled(process.env)})
  }catch(error){
    const status=(error as {status?:number})?.status
    return res.status(status===401||status===403?status:503).json({error:'Base holdings unavailable.'})
  }
}
