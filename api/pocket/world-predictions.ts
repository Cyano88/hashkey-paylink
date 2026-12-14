import {yearContract,yearSeries} from './year-contract.js'
import {inspectWorldSigningEnvelope} from './world-prediction-signature.js'
import {PublicKey} from '@solana/web3.js'

const metadataApi = 'https://api.world.xyz'
const orderApi = 'https://quote-api.world.xyz'
const dflowOrderApi = 'https://quote-api.dflow.net'
export const settlementMint = 'CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH'
const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const spotPairs:Record<string,string>={BTC:'XBTUSD',ETH:'ETHUSD',SOL:'SOLUSD',XRP:'XRPUSD',HYPE:'HYPEUSD',ZEC:'ZECUSD'}
type SpotPoint={time:number;price:number}
type SpotSeries={status:'live'|'delayed'|'unavailable'|'sources-disagree';last:SpotPoint|null;points:SpotPoint[]}
const spotCache=new Map<string,{until:number;value:SpotSeries}>()
const spotPending=new Map<string,Promise<SpotSeries>>()


async function readWorld(url: URL,timeout=12000) {
  const key = process.env.WORLD_API_KEY
  if (!key) throw Error('World API access is not configured.')
  const response = await fetch(url, {
    headers: {'x-api-key': key, 'user-agent': 'HashPayLink/1.0', accept: 'application/json'},
    redirect: 'error', signal: AbortSignal.timeout(timeout), cache: 'no-store',
  })
  if (!response.ok) {
    let reason = ''
    try {
      const body = await response.json()
      if (body && typeof body === 'object') {
        const candidate = [body.code, body.errorCode, body.message, body.msg, body.error,
          body.data?.code, body.data?.message, body.data?.msg]
          .find(value => typeof value === 'string' && value.trim())
        if (typeof candidate === 'string') reason = candidate.trim()
      }
    } catch { /* Keep provider diagnostics optional and never expose raw bodies. */ }
    reason = reason
      .replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g, '[redacted]')
      .replace(/(?:api[_-]?key|token|authorization)\s*[:=]\s*\S+/gi, '[redacted]')
      .slice(0, 180)
    if(url.origin===orderApi&&url.pathname==='/order'&&[400,422].includes(response.status)&&/amount[_ -]?(?:is[_ -]?)?too[_ -]?small|below (?:the )?minimum (?:trade|order|amount)/i.test(reason)){
      throw Object.assign(Error('This amount is below the current market minimum. Enter a larger amount.'),{status:422,code:'amount_too_small'})
    }
    if(url.origin===orderApi&&url.pathname==='/order'&&response.status===400&&reason==='route_not_found'){
      throw Object.assign(Error('There is no quote for this amount right now. Change the amount or choose another market.'),{status:422,code:'route_not_found'})
    }
    throw Error('World '+url.pathname+' returned HTTP '+response.status+(reason?' ('+reason+')':'')+'.')
  }
  return response.json()
}

export async function worldOrderStatus(signature:string) {
  if(!/^[1-9A-HJ-NP-Za-km-z]{70,90}$/.test(signature))throw Error('Invalid World order signature.')
  const key=process.env.DFLOW_API_KEY
  if(!key)throw Error('DFlow order status is not configured.')
  const url=new URL('/order-status',dflowOrderApi)
  url.searchParams.set('signature',signature)
  const response=await fetch(url,{headers:{'x-api-key':key,'user-agent':'HashPayLink/1.0',accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000),cache:'no-store'})
  if(!response.ok)throw Error('DFlow order status returned HTTP '+response.status+'.')
  const body=await response.json()
  const states=['pending','open','pendingClose','closed','expired','failed']
  if(!states.includes(body.status))throw Error('World order status unavailable.')
  const fills=Array.isArray(body.fills)?body.fills.flatMap((fill:Record<string,unknown>)=>{
    const input=String(fill.inAmount??''),output=String(fill.outAmount??'')
    return /^[1-9][0-9]*$/.test(input)&&/^[1-9][0-9]*$/.test(output)?[{inputUnits:input,outputUnits:output}]:[]
  }):[]
  return {status:body.status as 'pending'|'open'|'pendingClose'|'closed'|'expired'|'failed',fills}
}

type WorldMarket = {
  ticker: string; eventTicker: string; title: string; status: string; openTime: number; closeTime: number
  yesAsk?:string|null;noAsk?:string|null;yesSubTitle: string; rulesPrimary: string | {template: string; tokens: Record<string,{type:string;value:string|number}>}
  accounts: Record<string, {yesMint: string; noMint: string}>
}

export function bitcoinMarketRules(rules: WorldMarket['rulesPrimary'],showSpot=true) {
  let text: string
  if (typeof rules === 'string' && rules.trim()) text = rules.trim()
  else {
    if (!rules || typeof rules !== 'object' || typeof rules.template !== 'string') throw Error('Bitcoin market rules unavailable.')
    text = rules.template.replace(/\{(\w+)\}/g, (_, key: string) => {
      const token = rules.tokens?.[key]
      if (token?.type === 'string' && typeof token.value === 'string') return token.value
      if (token?.type === 'timestamp' && typeof token.value === 'number' && Number.isFinite(token.value)) {
        return new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',hour:'2-digit',minute:'2-digit',day:'numeric',month:'short'}).format(token.value*1000)+' UTC'
      }
      throw Error('Bitcoin market rules unavailable.')
    })
  }
  // Expose the market's actual comparison and times in customer language. Do not
  // silently invent a rule for a market whose published rule has another shape.
  const match = text.match(/^If the (?:[A-Za-z ]+ )?([A-Z]{2,10})\/USD (\d+)-second time-weighted average price at (.+?) is at least the (?:[A-Za-z ]+ )?\1\/USD \d+-second time-weighted average price at (.+?), then the market resolves to Yes\.?$/i)
  if (!match) throw Error('Bitcoin market rules are not available in a supported format.')
  const [,asset,seconds,closeTime,openTime] = match
  return `Resolves Up if the ${seconds}-second average ${asset}/USD price at ${closeTime} is at least the ${seconds}-second average at ${openTime}. Otherwise, it resolves Down.${showSpot?' The live spot price is indicative; the market result follows this comparison.':''}`
}

export function currentBitcoinMarket(series = 'WXBTC60M',ticker?:string) {
  if(yearSeries(series))return exactYearMarket(series,ticker)
  return readBitcoinMarket(series,false)
}
export function displayBitcoinMarket(series:string,ticker?:string){
  if(yearSeries(series))return exactYearMarket(series,ticker)
  return readBitcoinMarket(series,true)
}
async function readBitcoinMarket(series:string,displayOnly:boolean) {
  if(!special.has(series)&&!/^WX(?:BTC|ETH|SOL|HYPE|XRP)[1-9][0-9]{0,4}M$/.test(series))throw Object.assign(Error('Unsupported market.'),{status:400})
  const url = new URL('/api/v1/events', metadataApi)
  url.search = new URLSearchParams({seriesTicker: series, status: 'active', withNestedMarkets: 'true'}).toString()
  const {events} = await readWorld(url)
  const now = Date.now()/1000
  for (const event of events ?? []) {
    for (const market of (event.markets ?? []) as WorldMarket[]) {
      if (!market.ticker?.startsWith(series+'-') || (market.status !== 'active' && !(displayOnly && market.status==='inactive')) ||
          !(market.openTime <= now && now < market.closeTime)) continue
      if(special.has(series)&&(event.seriesTicker!==series||!validSpecial(series,market,event.category)))continue
      const account = market.accounts?.[settlementMint]
      if (!account || account.yesMint === account.noMint) continue
      const rules=bitcoinMarketRules(market.rulesPrimary,!isEquity(series))
      return {ticker: market.ticker, title: market.title, opensAt: market.openTime, closesAt: market.closeTime,
        ...(market.status==='inactive'?{paused:true,yesAsk:null,noAsk:null}:{yesAsk:market.yesAsk,noAsk:market.noAsk}),target: market.yesSubTitle, rules,
        up: new PublicKey(account.yesMint).toBase58(), down: new PublicKey(account.noMint).toBase58()}
    }
  }
  throw Object.assign(Error('This market is currently closed.'),{status:409})
}

export async function bitcoinProbabilityHistory(market: Awaited<ReturnType<typeof currentBitcoinMarket>>) {
  const end = Math.min(Math.floor(Date.now()/1000), market.closesAt)
  const long=!!yearContract(market.ticker)
  const start=long?Math.max(market.opensAt,end-86400):market.opensAt
  const url = new URL('/api/v1/market/'+encodeURIComponent(market.ticker)+'/percentage-history', metadataApi)
  url.search = new URLSearchParams({startTs:String(start),endTs:String(end),resolution:long?'3600':/^WX(ANT|NVDA)5M-/.test(market.ticker)?'5':'60'}).toString()
  const series = await readWorld(url,4000)
  if (series.yesMint !== market.up || series.noMint !== market.down || !Array.isArray(series.points)) return []
  return series.points.filter((p: {ts:number;percentage:number}) =>
    Number.isInteger(p.ts) && p.ts >= start && p.ts <= end &&
    Number.isFinite(p.percentage) && p.percentage >= 0 && p.percentage <= 1
  ).sort((a:{ts:number}, b:{ts:number})=>a.ts-b.ts)
}

async function krakenSpotSeries(asset:string,open:number,close:number):Promise<SpotSeries|null>{
  const pair=spotPairs[asset]
  if(!pair)return null
  const base='https://api.kraken.com/0/public/'
  const [tradesResponse,candlesResponse]=await Promise.all([
    fetch(base+'Trades?'+new URLSearchParams({pair}),{signal:AbortSignal.timeout(4500),cache:'no-store'}),
    fetch(base+'OHLC?'+new URLSearchParams({pair,interval:'1',since:String(Math.floor(Math.max(0,open-60)/60)*60)}),{signal:AbortSignal.timeout(4500),cache:'no-store'}),
  ])
  if(!tradesResponse.ok||!candlesResponse.ok)throw Error('Spot price source unavailable.')
  const [tradesBody,candlesBody]=await Promise.all([tradesResponse.json(),candlesResponse.json()])
  if(tradesBody.error?.length||candlesBody.error?.length)throw Error('Spot price source unavailable.')
  const tradeRow=Object.entries(tradesBody.result||{}).find(([key])=>key!=='last')?.[1]
  const latest=Array.isArray(tradeRow)?tradeRow.reduce((best:any,row:any)=>Array.isArray(row)&&Number(row[2])>Number(best?.[2])?row:best,null):null
  const tick=Array.isArray(latest)?{time:Number(latest[2]),price:Number(latest[0])}:null
  const candleRow=Object.entries(candlesBody.result||{}).find(([key])=>key!=='last')?.[1]
  const now=Date.now()/1000
  const points=Array.isArray(candleRow)?candleRow.flatMap((row:any)=>{
    if(!Array.isArray(row)||row.length<5)return []
    const time=Number(row[0])+59,price=Number(row[4])
    return Number.isFinite(time)&&time>=Math.max(0,open-60)&&time<close&&time<=now&&Number.isFinite(price)&&price>0?[{time,price}]:[]
  }):[]
  return {status:tick&&tick.time<=now+5&&now-tick.time<=20?'live':tick&&now-tick.time<=90?'delayed':'unavailable',last:tick&&Number.isFinite(tick.time)&&Number.isFinite(tick.price)&&tick.price>0?tick:null,points:points.sort((a,b)=>a.time-b.time)}
}

async function coinbaseSpotSeries(asset:string,open:number,close:number):Promise<SpotSeries|null>{
  const product='https://api.exchange.coinbase.com/products/'+encodeURIComponent(asset+'-USD')
  const [tickerResponse,candlesResponse]=await Promise.all([
    fetch(product+'/ticker',{signal:AbortSignal.timeout(4500),cache:'no-store'}),
    fetch(product+'/candles?'+new URLSearchParams({granularity:'60',start:new Date(Math.max(0,open-60)*1000).toISOString(),end:new Date(Math.min(Date.now()/1000,close)*1000).toISOString()}),{signal:AbortSignal.timeout(4500),cache:'no-store'}),
  ])
  if(!tickerResponse.ok)throw Error('Spot price source unavailable.')
  const [ticker,candles]=await Promise.all([tickerResponse.json(),candlesResponse.ok?candlesResponse.json():Promise.resolve([])])
  const tick={time:Date.parse(ticker.time)/1000,price:Number(ticker.price)}
  const now=Date.now()/1000
  const points=Array.isArray(candles)?candles.flatMap((row:any)=>{
    if(!Array.isArray(row)||row.length<5)return []
    const time=Number(row[0])+59,price=Number(row[4])
    return Number.isFinite(time)&&time>=Math.max(0,open-60)&&time<close&&time<=now&&Number.isFinite(price)&&price>0?[{time,price}]:[]
  }):[]
  return {status:Number.isFinite(tick.time)&&tick.time<=now+5&&now-tick.time<=20?'live':Number.isFinite(tick.time)&&now-tick.time<=90?'delayed':'unavailable',last:Number.isFinite(tick.time)&&Number.isFinite(tick.price)&&tick.price>0?tick:null,points:points.sort((a,b)=>a.time-b.time)}
}

/** Spot display is indicative only. Use two independent feeds when both are fresh;
 * never present an old quote as current or silently fall back to an unrelated price. */
export async function worldSpotSeries(asset:string,open:number,close:number):Promise<SpotSeries>{
  if(!spotPairs[asset]||!Number.isSafeInteger(open)||!Number.isSafeInteger(close)||close<=open||close-open>60*60)throw Object.assign(Error('Invalid spot-price request.'),{status:400})
  const cacheKey=asset+':'+open+':'+close,cached=spotCache.get(cacheKey)
  if(cached&&Date.now()<cached.until)return cached.value
  const pending=spotPending.get(cacheKey)
  if(pending)return pending
  const task=(async()=>{
    const results=await Promise.allSettled([krakenSpotSeries(asset,open,close),coinbaseSpotSeries(asset,open,close)])
    const feeds=results.flatMap(result=>result.status==='fulfilled'&&result.value?[result.value]:[])
    const fresh=feeds.filter(feed=>feed.status==='live'&&feed.last)
    let value:SpotSeries
    if(fresh.length>1){
      const low=Math.min(...fresh.map(feed=>feed.last!.price)),high=Math.max(...fresh.map(feed=>feed.last!.price))
      if((high-low)/low>0.01)value={status:'sources-disagree',last:null,points:[]}
      else value=fresh.sort((a,b)=>b.last!.time-a.last!.time)[0]
    }else if(fresh.length===1)value=fresh[0]
    else{
      const delayed=feeds.filter(feed=>feed.last).sort((a,b)=>b.last!.time-a.last!.time)[0]
      value=delayed?{...delayed,status:'delayed'}:{status:'unavailable',last:null,points:[]}
    }
    value={...value,points:value.points.filter(point=>point.time>=Math.max(0,open-60)&&point.time<close&&point.time<=Date.now()/1000).slice(-120)}
    spotCache.set(cacheKey,{until:Date.now()+5000,value})
    return value
  })().finally(()=>spotPending.delete(cacheKey))
  spotPending.set(cacheKey,task)
  return task
}

// Inspect the quote and pass its signing envelope to the caller for server-side verification.
export async function inspectBitcoinOrder(market: Awaited<ReturnType<typeof currentBitcoinMarket>>,
  side: 'up'|'down', usdcUnits: string, wallet?: PublicKey,
  inspectTransaction?: (tx: ReturnType<typeof inspectWorldSigningEnvelope>, minimumOutputUnits: string, order: {direction:'buy'|'sell';inputMint:string;outputMint:string;inputUnits:string;outputUnits:string;executionMode:'sync'|'async'}) => Promise<void>, reserveBytes = 0, direction: 'buy'|'sell' = 'buy', payment: 'CASH'|'USDC' = 'USDC') {
  if (!/^[1-9][0-9]{0,18}$/.test(usdcUnits)) throw Error('Invalid order amount.')
  const inputMint = direction === 'buy' ? (payment === 'CASH' ? settlementMint : usdcMint) : market[side]
  const outputMint = direction === 'buy' ? market[side] : settlementMint
  const url = new URL('/order', orderApi)
  url.search = new URLSearchParams({inputMint, outputMint, amount: usdcUnits,
    transactionVersion: 'v0', ...(reserveBytes ? {reserveTransactionSize:String(reserveBytes)} : {}), ...(wallet ? {userPublicKey: wallet.toBase58()} : {})}).toString()
  const q = await readWorld(url)
  if (Date.now() >= market.closesAt*1000 || q.inputMint !== inputMint || q.outputMint !== outputMint ||
      String(q.inAmount) !== usdcUnits || !/^[1-9][0-9]*$/.test(String(q.minOutAmount)) ||
      !/^[1-9][0-9]*$/.test(String(q.outAmount)) || BigInt(q.minOutAmount)>BigInt(q.outAmount)) {
    throw Error('World quote no longer matches this selection.')
  }
  if (direction === 'sell' && q.executionMode !== 'sync' && q.executionMode !== 'async') throw Error('World sale execution mode is unavailable.')
  const executionMode: 'sync'|'async' = q.executionMode === 'async' ? 'async' : 'sync'
  const quote = {direction, side, inputUnits: usdcUnits, outputUnits: String(q.outAmount), minimumOutputUnits: String(q.minOutAmount),
    outcomeUnits: direction === 'buy' ? String(q.outAmount) : usdcUnits,
    minimumOutcomeUnits: direction === 'buy' ? String(q.minOutAmount) : usdcUnits,
    inputMint, outputMint, executionMode}
  if (!wallet) return quote
  if (typeof q.transaction !== 'string' || q.transaction.length>1644) throw Error('No compatible Pocket transaction returned.')
  const tx = inspectWorldSigningEnvelope(q.transaction, wallet)
  await inspectTransaction?.(tx, quote.minimumOutputUnits, {direction,inputMint,outputMint,inputUnits:usdcUnits,outputUnits:String(q.outAmount),executionMode})
  const message = tx.message
  const instructions = message.compiledInstructions.map(instruction => ({
    program: message.staticAccountKeys[instruction.programIdIndex].toBase58(),
    accounts: Array.from(instruction.accountKeyIndexes),
    dataHex: Buffer.from(instruction.data).toString('hex'),
  }))
  // The original DFlow swap has a variable action vector followed by three fixed fields.
  // Read these for inspection only. They do not establish the wallet debit or destination.
  const swapTerms = instructions.flatMap(({program, dataHex}) => {
    if (program !== 'DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH' ||
        !dataHex.startsWith('f8c69e91e17587c8') || dataHex.length < 48) return []
    const data = Buffer.from(dataHex, 'hex')
    const quotedUnits = data.readBigUInt64LE(data.length - 12).toString()
    return [{
      quotedUnits,
      matchesOrderOutput: quotedUnits === quote.outputUnits,
      slippageBps: data.readUInt16LE(data.length - 4),
      platformFeeBps: data.readUInt16LE(data.length - 2),
      matchesMinimumOutput: BigInt(quotedUnits) * BigInt(10_000-data.readUInt16LE(data.length-4)) / 10_000n >= BigInt(quote.minimumOutputUnits),
    }]
  })
  return {...quote, wireVersion: message.version, bytes: tx.serialize().length,
    signerCount: tx.signatures.length, walletSignerIndex: 0,
    ...quote,
    staticAccounts: message.staticAccountKeys.map(account => account.toBase58()),
    lookupTables: message.addressTableLookups.map(table => ({
      address: table.accountKey.toBase58(),
      writable: Array.from(table.writableIndexes),
      readonly: Array.from(table.readonlyIndexes),
    })), instructions, swapTerms}

}

type WorldOrderBasis = {status:string;createdAt?:number;metadata?:Record<string,string>}

function tokenUnits(raw:unknown):bigint|null {
  const value=String(raw??'')
  if(!/^\d+(?:\.\d{1,6})?$/.test(value))return null
  const [whole,fraction='']=value.split('.')
  return BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'))
}

function unitCandidates(raw:unknown):bigint[] {
  const value=String(raw??'')
  if(!/^\d+(?:\.\d{1,6})?$/.test(value))return []
  if(value.includes('.')){const parsed=tokenUnits(value);return parsed===null?[]:[parsed]}
  const integer=BigInt(value)
  return [integer,integer*1000000n]
}

export async function worldOpenPositionValue(wallet: string, orders:WorldOrderBasis[] = []) {
  const key = new PublicKey(wallet)
  const url = new URL('/api/v1/positions', metadataApi)
  url.searchParams.set('wallet', key.toBase58())
  const {positions} = await readWorld(url)
  if (!Array.isArray(positions)) throw Error('Missing positions.')
  // Portfolio rows should not wait for a separate paginated market-catalog read.
  // Use only the short-lived catalog cache for the optional "Open market" action.
  const activeTickers=activeMarketTickersFromCache()
  type Basis={spent:bigint;outcome:bigint;valid:boolean}
  const confirmedBasis=new Map<string,Basis>()
  const candidateBasis=new Map<string,Basis>()
  const applyOrder=(basis:Map<string,Basis>,order:WorldOrderBasis)=>{
    const m=order.metadata
    if(m?.network!=='solana'||m.walletAddress!==key.toBase58()||!m.ticker||!m.side||!m.amount||!/^\d+$/.test(m.amount))return
    const side=m.side==='up'?'yes':m.side==='down'?'no':m.side
    if(side!=='yes'&&side!=='no')return
    const k=m.ticker+':'+side,previous=basis.get(k)||{spent:0n,outcome:0n,valid:true}
    if(m.direction==='sell'){
      const sold=String(m.filledInputUnits||m.amount)
      if(!/^\d+$/.test(sold)||BigInt(sold)>previous.outcome){basis.set(k,{spent:0n,outcome:0n,valid:false});return}
      const removed=previous.outcome===0n?0n:previous.spent*BigInt(sold)/previous.outcome
      basis.set(k,{spent:previous.spent-removed,outcome:previous.outcome-BigInt(sold),valid:previous.valid})
      return
    }
    const receivedUnits=m.amountOut||m.outcomeUnits||m.outputUnits
    const spentUnits=m.filledInputUnits||m.amount
    if(!receivedUnits||!/^\d+$/.test(receivedUnits)||!/^\d+$/.test(spentUnits))return
    basis.set(k,{spent:previous.spent+BigInt(spentUnits),outcome:previous.outcome+BigInt(receivedUnits),valid:previous.valid})
  }
  const ordered=[...orders].sort((a,b)=>(a.createdAt||0)-(b.createdAt||0))
  for(const order of ordered){
    if(order.status==='completed')applyOrder(confirmedBasis,order)
    if(order.status==='completed'||(order.status==='submitted'&&order.metadata?.txHash&&order.metadata?.signedTransaction))applyOrder(candidateBasis,order)
  }
  const matchingCost=(basis:Map<string,Basis>,bucket:string,held:bigint[])=>{
    const tracked=basis.get(bucket)
    return tracked?.valid&&held.includes(tracked.outcome)?tracked.spent:null
  }
  const items=positions.map(position=>{
    const side=String(position.outcome||'').toLowerCase()
    const key=String(position.marketTicker||'')+':'+side
    const held=unitCandidates(position.size)
    const costUnits=matchingCost(confirmedBasis,key,held)??matchingCost(candidateBasis,key,held)
    const usd=position.settlementMint===settlementMint?worldDollars(position.marketValueUsd):null
    const costUsd=costUnits!==null?Number(costUnits)/1e6:null
    const pnlUsd=usd!==null&&costUsd!==null?Math.round((usd-costUsd)*1e6)/1e6:null
    return {id:position.outcomeMint,ticker:position.marketTicker,size:position.size,title:position.marketTitle,side,usd,costUsd,pnlUsd,sellable:activeTickers.has(String(position.marketTicker||''))}
  })
  const valueUsd=items.every(p=>p.usd!==null)?items.reduce((sum,p)=>sum+p.usd!,0):null
  const pnlUsd=items.every(p=>p.pnlUsd!==null)?items.reduce((sum,p)=>sum+p.pnlUsd!,0):null
  return {items,valueUsd,pnlUsd}
}

function worldDollars(raw:unknown){
  if(typeof raw!=='string'||!/^\d+(?:\.\d+)?$/.test(raw))return null
  const value=Number(raw)/1e6
  return Number.isFinite(value)?value:null
}

export async function worldRecentActivity(wallet:string,orders:WorldOrderBasis[]=[]){
  const url=new URL('/api/v1/activity',metadataApi)
  url.search=new URLSearchParams({wallet:new PublicKey(wallet).toBase58(),limit:'25'}).toString()
  const {activity}=await readWorld(url)
  if(!Array.isArray(activity))throw Error('Missing activity.')
  const completeHistory=activity.length<25
  const key=new PublicKey(wallet).toBase58()
  const basis=new Map<string,number>()
  for(const order of orders){
    const m=order.metadata
    if(order.status!=='completed'||m?.network!=='solana'||m.walletAddress!==key||!m.ticker||!m.side||!m.amount||!/^[0-9]+$/.test(m.amount))continue
    const side=m.side==='up'?'yes':m.side==='down'?'no':m.side
    if(side!=='yes'&&side!=='no')continue
    const bucket=m.ticker+':'+side
    basis.set(bucket,(basis.get(bucket)||0)+Number(BigInt(m.amount))/1e6)
  }
  const normalized=activity.map((row:any)=>{
    const side=String(row.side||'')
    const match=side.match(/^(buy|sell|redeem|burn)_(yes|no)$/)
    return {id:String(row.signature||'')+':'+String(row.eventIndex??''),txHash:String(row.signature||''),title:String(row.marketTitle||'Prediction market'),ticker:String(row.marketTicker||row.ticker||''),side,time:Number(row.blockTimestamp)||undefined,usd:row.settlementMint===settlementMint?worldDollars(row.totalUsd):null,result:match?.[1]==='redeem'?'won' as const:match?.[1]==='burn'?'lost' as const:undefined,outcome:match?.[2]||'',kind:match?.[1]||'',status:match?.[1]==='redeem'||match?.[1]==='burn'?'settled':'completed'}
  })
  const settlements=new Map<string,{result:'won'|'lost';payout:number;proceeds:number;time?:number;row:typeof normalized[number]}>()
  for(const item of normalized){
    if(!item.result||!item.ticker||!item.outcome)continue
    const bucket=item.ticker+':'+item.outcome
    const current=settlements.get(bucket)||{result:item.result,payout:0,proceeds:0,time:item.time,row:item}
    if(item.result==='won')current.result='won'
    if(item.kind==='redeem'&&typeof item.usd==='number')current.payout+=item.usd
    if((item.time||0)>=(current.time||0)){current.time=item.time;current.row=item}
    settlements.set(bucket,current)
  }
  for(const item of normalized){
    if(item.kind!=='sell'||!item.ticker||!item.outcome||typeof item.usd!=='number')continue
    const current=settlements.get(item.ticker+':'+item.outcome)
    if(current)current.proceeds+=item.usd
  }
  const emitted=new Set<string>()
  const items:Array<{id:string;title:string;side:string;outcome?:string;kind?:string;status?:string;time:number|undefined;usd:number|null;ticker?:string;txHash?:string;result?:'won'|'lost';pnlUsd?:number|null}>=normalized.flatMap(item=>{
    if(!item.result||!item.ticker||!item.outcome)return [{id:item.id,title:item.title,side:item.side,outcome:item.outcome,kind:item.kind,status:item.status,time:item.time,usd:item.usd,ticker:item.ticker,txHash:item.txHash}]
    const bucket=item.ticker+':'+item.outcome
    if(emitted.has(bucket))return []
    emitted.add(bucket)
    const summary=settlements.get(bucket)!
    const cost=basis.get(bucket)
    return [{id:summary.row.id,txHash:summary.row.txHash,title:summary.row.title,side:summary.result,outcome:summary.row.outcome,kind:summary.row.kind,status:'settled',ticker:item.ticker,time:summary.time,usd:summary.payout||null,result:summary.result,pnlUsd:completeHistory&&typeof cost==='number'?Math.round((summary.payout+summary.proceeds-cost)*100)/100:null}]
  })
  const trades=normalized.filter(item=>(item.kind==='buy'||item.kind==='sell')&&item.ticker)
  const volumeUsd=completeHistory&&trades.every(item=>typeof item.usd==='number')?Math.round(trades.reduce((sum,item)=>sum+(item.usd||0),0)*100)/100:null
  const marketsTraded=completeHistory?new Set(trades.filter(item=>item.kind==='buy').map(item=>item.ticker)).size:null
  const settled=items.filter(item=>'result' in item&&item.result)
  const realizedPnlUsd=completeHistory&&settled.every(item=>typeof item.pnlUsd==='number')?Math.round(settled.reduce((sum,item)=>sum+(item.pnlUsd||0),0)*100)/100:completeHistory?0:null
  return {items,completeHistory,volumeUsd,marketsTraded,realizedPnlUsd}
}

type MarketCard={series:string;ticker:string;asset:string;minutes:number;opensAt:number;closesAt:number;yesAsk:string|null;noAsk:string|null}
type Board={cards:MarketCard[];paused:MarketCard[]}
let board: (Board & {until:number})|undefined
let pendingBoard: Promise<Board>|undefined
const special=new Map([
  ['WXANT5M',{asset:'ANT',title:/^Anthropic price up\b/i,category:'finance'}],
  ['WXNVDA5M',{asset:'NVDA',title:/^NVIDIA price up\b/i,category:'finance'}],
  ['WXZEC5M',{asset:'ZEC',title:/^ZEC price up\b/i,category:'crypto'}]
])
const isEquity=(series:string)=>special.get(series)?.category==='finance'
function validSpecial(series:string,m:WorldMarket,category?:string){
  const expected=special.get(series)
  return expected&&category?.toLowerCase()===expected.category&&m.closeTime-m.openTime===300&&expected.title.test(m.title)&&
    typeof m.rulesPrimary==='object'&&m.rulesPrimary?.tokens?.source?.value==='Chainlink '+expected.asset+'/USD 60-second time-weighted average'&&
    /^Price to beat: \$[\d,]+(?:\.\d+)?$/.test(m.yesSubTitle)
}
type CachedFinance={until:number;result:Promise<Board>;active:MarketCard[]}
let finance:CachedFinance|undefined
function equityBoard(){
  if(finance&&finance.until>Date.now())return finance.result
  const result=readBoard(true).catch(()=>({cards:[],paused:[]})).then(data=>{
    entry.active=data.cards
    entry.until=Math.min(entry.until,...[...data.cards,...data.paused].map(card=>card.closesAt*1000))
    return data
  })
  const entry:CachedFinance={until:Date.now()+10000,result,active:[]}
  finance=entry
  return result
}
export async function predictionBoard(extended=false){
  const [crypto,equity]=await Promise.all([cryptoMarketBoard(extended),equityBoard()])
  const include=(c:MarketCard)=>extended||c.asset==='ANT'
  return {cards:[...crypto.cards,...equity.cards.filter(include)],paused:[...crypto.paused,...equity.paused.filter(include)]}
}
async function readBoard(equity=false):Promise<Board>{
  const cards=new Map<string,MarketCard>(),paused=new Map<string,MarketCard>()
  const seen=new Set<string>()
  let cursor=''
  do{
    const url=new URL('/api/v1/events',metadataApi)
    url.search=new URLSearchParams({category:equity?'Finance':'Crypto',status:'active',withNestedMarkets:'true',limit:'200',...(cursor?{cursor}:{})}).toString()
    const page=await readWorld(url,equity?5500:12000)
    if(!Array.isArray(page.events))throw Error('Market list unavailable.')
    const now=Date.now()/1000
    for(const event of page.events){

      const match=equity?/^WX(ANT|NVDA)(5)M$/.exec(event.seriesTicker):/^WX(BTC|ETH|SOL|HYPE|XRP|ZEC)([1-9][0-9]{0,4})M$/.exec(event.seriesTicker)
      if(!match)continue
      for(const m of event.markets??[]){
        if((equity||match[1]==='ZEC')&&!validSpecial(event.seriesTicker,m,event.category))continue
        const minutes=Number(match[2])
        if((m.status!=='active'&&m.status!=='inactive')||m.openTime>now||m.closeTime<=now||m.closeTime-m.openTime!==60*minutes||
           !m.ticker?.startsWith(event.seriesTicker+'-')||!m.accounts?.[settlementMint]?.yesMint||!m.accounts?.[settlementMint]?.noMint)continue
        const inactive=m.status==='inactive'
        const target=inactive?paused:cards
        target.set(m.ticker,{series:event.seriesTicker,ticker:m.ticker,asset:match[1],minutes,opensAt:m.openTime,closesAt:m.closeTime,yesAsk:inactive?null:m.yesAsk??null,noAsk:inactive?null:m.noAsk??null})
      }
    }
    cursor=page.cursor||''
    if(cursor&&seen.has(cursor))throw Error('Incomplete market list.')
    seen.add(cursor)
  }while(cursor)
  const sort=(a:MarketCard,b:MarketCard)=>a.minutes-b.minutes||a.asset.localeCompare(b.asset)
  return {cards:[...cards.values()].sort(sort),paused:[...paused.values()].filter(m=>!cards.has(m.ticker)).sort(sort)}
}
export async function cryptoMarketBoard(extended=false):Promise<Board>{
  const data=await allCryptoMarkets()
  if(extended)return data
  return {cards:data.cards.filter(c=>c.asset!=='ZEC'),paused:data.paused.filter(c=>c.asset!=='ZEC')}
}
async function allCryptoMarkets():Promise<Board>{
  if(board&&Date.now()<board.until)return {cards:board.cards,paused:board.paused}
  if(!pendingBoard)pendingBoard=readBoard().then(data=>{
    board={until:Math.min(Date.now()+10000,...[...data.cards,...data.paused].map(card=>card.closesAt*1000)),...data}
    return data
  }).finally(()=>{pendingBoard=undefined})
  return pendingBoard
}
export async function cryptoMarketCards(){return (await cryptoMarketBoard()).cards}

function activeMarketTickersFromCache(){
  const now=Date.now()
  const cards=board&&now<board.until?board.cards:[]
  const equities=finance&&now<finance.until?finance.active:[]
  return new Set([...cards,...equities].filter(card=>card.closesAt*1000>now).map(card=>card.ticker))
}

type HistoryPoint={ts:number;percentage:number}
const histories=new Map<string,{ticker:string;until:number;request:Promise<HistoryPoint[]>}>()
export function equityHistory(market:Awaited<ReturnType<typeof displayBitcoinMarket>>):Promise<HistoryPoint[]>{
  const series=market.ticker.split('-')[0]
  if((!isEquity(series)&&!yearContract(market.ticker))||market.closesAt*1000<=Date.now())return Promise.resolve([])
  const cached=histories.get(market.ticker)
  if(cached?.ticker===market.ticker&&cached.until>Date.now())return cached.request
  const request=bitcoinProbabilityHistory(market).catch(()=>[])
  histories.set(market.ticker,{ticker:market.ticker,until:Date.now()+4500,request})
  return request
}

type YearMarket=WorldMarket&{marketType:string;noSubTitle:string;rulesSecondary:WorldMarket['rulesPrimary']}
type YearEvent={ticker:string;seriesTicker:string;category:string;markets:YearMarket[]}
const yearClose=1798750800
function yearRules(m:YearMarket,c:NonNullable<ReturnType<typeof yearContract>>){
  const primary=m.rulesPrimary,secondary=m.rulesSecondary
  if(!primary||typeof primary==='string'||!secondary||typeof secondary==='string')return
  const tokens=primary.tokens
  if(c.asset==='BTC'){
    if(!secondary.template.startsWith('The Bitcoin price is the BTC/USD price reported on-chain by Chainlink'))return
    if(m.ticker==='WXBTCYR-26200K-YES'){
      if(primary.template!=='Resolves YES if the price of Bitcoin (BTC/USD) trades above $200,000 at any point during 2026; otherwise resolves NO.')return
    }else if(tokens?.threshold?.value!==c.range||primary.template!=='Resolves YES if the price of Bitcoin (BTC/USD) trades {threshold} at any point during 2026; otherwise resolves NO.')return
  }else if(m.ticker==='WXSPXPOS-26YE-YES'){
    if(primary.template!=='Resolves YES if the S&P 500 closes 2026 above its 2025 year-end closing level; otherwise resolves NO.')return
  }else if(tokens?.range?.value!==c.range||tokens.index?.value!==c.name+' Index'||tokens.closeTime?.value!==yearClose||
    primary.template!=='Resolves YES if the value of the {index} at {closeTime} is {range}; otherwise resolves NO.')return
  const rules=[primary,secondary].map(r=>r.template.replace(/\{(\w+)\}/g,(_,k:string)=>{
    const v=r.tokens?.[k]
    if(v?.type==='timestamp'&&v.value===yearClose)return '31 Dec 2026, 21:00 UTC'
    return v?.type==='string'?String(v.value):'{unknown}'
  })).join(' ')
  return !/[{}]/.test(rules)&&rules.length<1200?rules:undefined
}
function yearRow(e:YearEvent,m:YearMarket){
  const c=yearContract(m.ticker),now=Date.now()/1000
  if(!c||m.marketType!=='binary'||m.status!=='active'||m.eventTicker!==e.ticker||
     e.ticker!==m.ticker.slice(0,m.ticker.lastIndexOf('-'))||e.seriesTicker!==m.ticker.split('-')[0]||
     e.category?.toLowerCase()!==(c.asset==='BTC'?'crypto':'finance')||m.title!==c.title||m.yesSubTitle!=='Yes'||m.noSubTitle!=='No'||
     !Number.isSafeInteger(m.openTime)||m.openTime>now||m.closeTime!==yearClose||now>=m.closeTime)return
  const rules=yearRules(m,c),acc=m.accounts?.[settlementMint]
  if(!rules||!acc?.yesMint||!acc.noMint||acc.yesMint===acc.noMint)return
  const ask=(p?:string|null)=>p&&Number(p)>0&&Number(p)<1?p:null
  try{return {ticker:m.ticker,title:c.question,opensAt:m.openTime,closesAt:m.closeTime,
    yesAsk:ask(m.yesAsk),noAsk:ask(m.noAsk),target:c.label,rules,
    up:new PublicKey(acc.yesMint).toBase58(),down:new PublicKey(acc.noMint).toBase58()}}
  catch{return}
}
type YearRow=NonNullable<ReturnType<typeof yearRow>>
const yearCache=new Map<string,{until:number;request:Promise<YearRow[]>}>()
function readYear(series:string){
  const cached=yearCache.get(series)
  if(cached&&cached.until>Date.now())return cached.request
  const url=new URL('/api/v1/events',metadataApi)
  url.search=new URLSearchParams({seriesTicker:series,status:'active',withNestedMarkets:'true',limit:'200'}).toString()
  const request=readWorld(url,7000).then(({events}:{events:YearEvent[]})=>{
    const rows:YearRow[]=[]
    for(const e of events)if(e.seriesTicker===series)for(const m of e.markets??[]){
      const row=yearRow(e,m)
      if(row)rows.push(row)
    }
    return rows
  })
  yearCache.set(series,{until:Math.min(yearClose*1000,Date.now()+10000),request})
  return request
}
export async function yearBoard(){
  if(Date.now()>=yearClose*1000)return {cards:[],partial:false}
  const results=await Promise.allSettled(['WXBTCYR','WXSPXPOS','WXSPX','WXNDX'].map(readYear))
  if(results.every(r=>r.status==='rejected'))throw Error('Year markets unavailable.')
  const rows=results.flatMap(r=>r.status==='fulfilled'?r.value:[])
  return {partial:results.some(r=>r.status==='rejected'),cards:rows.map(({ticker,yesAsk,noAsk,closesAt})=>({ticker,yesAsk,noAsk,closesAt}))}
}
async function exactYearMarket(series:string,ticker?:string){
  if(!ticker||!yearContract(ticker)||ticker.split('-')[0]!==series)throw Object.assign(Error('Invalid market.'),{status:400})
  const row=(await readYear(series)).find(m=>m.ticker===ticker)
  if(!row||Date.now()>=row.closesAt*1000)throw Object.assign(Error('This market is closed.'),{status:409})
  return row
}
