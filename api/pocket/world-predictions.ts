import {inspectWorldSigningEnvelope} from './world-prediction-signature.js'
import {PublicKey} from '@solana/web3.js'

const metadataApi = 'https://api.world.xyz'
const orderApi = 'https://quote-api.world.xyz'
const settlementMint = 'CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH'
const usdcMint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'


async function readWorld(url: URL) {
  const key = process.env.WORLD_API_KEY
  if (!key) throw Error('World API access is not configured.')
  const response = await fetch(url, {
    headers: {'x-api-key': key, 'user-agent': 'HashPayLink/1.0', accept: 'application/json'},
    redirect: 'error', signal: AbortSignal.timeout(12000), cache: 'no-store',
  })
  if (!response.ok) throw Error('World '+url.pathname+' returned HTTP '+response.status+'.')
  return response.json()
}

type WorldMarket = {
  ticker: string; eventTicker: string; title: string; status: string; openTime: number; closeTime: number
  yesAsk?:string|null;noAsk?:string|null;yesSubTitle: string; rulesPrimary: string | {template: string; tokens: Record<string,{type:string;value:string|number}>}
  accounts: Record<string, {yesMint: string; noMint: string}>
}

export function bitcoinMarketRules(rules: WorldMarket['rulesPrimary']) {
  if (typeof rules === 'string' && rules.trim()) return rules
  if (!rules || typeof rules !== 'object' || typeof rules.template !== 'string') throw Error('Bitcoin market rules unavailable.')
  return rules.template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const token = rules.tokens?.[key]
    if (token?.type === 'string' && typeof token.value === 'string') return token.value
    if (token?.type === 'timestamp' && typeof token.value === 'number' && Number.isFinite(token.value)) {
      return new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',hour:'2-digit',minute:'2-digit',day:'numeric',month:'short'}).format(token.value*1000)+' UTC'
    }
    throw Error('Bitcoin market rules unavailable.')
  })
}

export async function currentBitcoinMarket(series = 'WXBTC60M') {
  if(!/^WX(?:BTC|ETH|SOL|HYPE|XRP)[1-9][0-9]{0,4}M$/.test(series))throw Object.assign(Error('Unsupported market.'),{status:400})
  const url = new URL('/api/v1/events', metadataApi)
  url.search = new URLSearchParams({seriesTicker: series, status: 'active', withNestedMarkets: 'true'}).toString()
  const {events} = await readWorld(url)
  const now = Date.now()/1000
  for (const event of events ?? []) {
    for (const market of (event.markets ?? []) as WorldMarket[]) {
      if (!market.ticker?.startsWith(series+'-') || market.status !== 'active' ||
          !(market.openTime <= now && now < market.closeTime)) continue
      const account = market.accounts?.[settlementMint]
      if (!account || account.yesMint === account.noMint) continue
      return {ticker: market.ticker, title: market.title, opensAt: market.openTime, closesAt: market.closeTime,
        yesAsk:market.yesAsk,noAsk:market.noAsk,target: market.yesSubTitle, rules: bitcoinMarketRules(market.rulesPrimary),
        up: new PublicKey(account.yesMint).toBase58(), down: new PublicKey(account.noMint).toBase58()}
    }
  }
  throw Error('This market is currently closed.')
}

export async function bitcoinProbabilityHistory(market: Awaited<ReturnType<typeof currentBitcoinMarket>>) {
  const end = Math.min(Math.floor(Date.now()/1000), market.closesAt)
  const url = new URL('/api/v1/market/'+encodeURIComponent(market.ticker)+'/percentage-history', metadataApi)
  url.search = new URLSearchParams({startTs:String(market.opensAt),endTs:String(end),resolution:'60'}).toString()
  const series = await readWorld(url)
  if (series.yesMint !== market.up || series.noMint !== market.down || !Array.isArray(series.points)) return []
  return series.points.filter((p: {ts:number;percentage:number}) =>
    Number.isInteger(p.ts) && p.ts >= market.opensAt && p.ts <= end &&
    Number.isFinite(p.percentage) && p.percentage >= 0 && p.percentage <= 1
  ).sort((a:{ts:number}, b:{ts:number})=>a.ts-b.ts)
}

// Inspect the quote and pass its signing envelope to the caller for server-side verification.
export async function inspectBitcoinOrder(market: Awaited<ReturnType<typeof currentBitcoinMarket>>,
  side: 'up'|'down', usdcUnits: string, wallet?: PublicKey,
  inspectTransaction?: (tx: ReturnType<typeof inspectWorldSigningEnvelope>, minimumOutcomeUnits: string) => Promise<void>, reserveBytes = 0) {
  if (!/^[1-9][0-9]{0,18}$/.test(usdcUnits)) throw Error('Invalid USDC amount.')
  const url = new URL('/order', orderApi)
  url.search = new URLSearchParams({inputMint: usdcMint, outputMint: market[side], amount: usdcUnits,
    transactionVersion: 'v0', ...(reserveBytes ? {reserveTransactionSize:String(reserveBytes)} : {}), ...(wallet ? {userPublicKey: wallet.toBase58()} : {})}).toString()
  const q = await readWorld(url)
  if (Date.now() >= market.closesAt*1000 || q.inputMint !== usdcMint || q.outputMint !== market[side] ||
      String(q.inAmount) !== usdcUnits || !/^[1-9][0-9]*$/.test(String(q.minOutAmount)) ||
      !/^[1-9][0-9]*$/.test(String(q.outAmount)) || BigInt(q.minOutAmount)>BigInt(q.outAmount)) {
    throw Error('World quote no longer matches this selection.')
  }
  const quote = {side, inputUnits: usdcUnits, outcomeUnits: String(q.outAmount), minimumOutcomeUnits: String(q.minOutAmount)}
  if (!wallet) return quote
  if (typeof q.transaction !== 'string' || q.transaction.length>1644) throw Error('No compatible Pocket transaction returned.')
  const tx = inspectWorldSigningEnvelope(q.transaction, wallet)
  await inspectTransaction?.(tx, quote.minimumOutcomeUnits)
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
      matchesOrderOutput: quotedUnits === quote.outcomeUnits,
      slippageBps: data.readUInt16LE(data.length - 4),
      platformFeeBps: data.readUInt16LE(data.length - 2),
    }]
  })
  return {...quote, wireVersion: message.version, bytes: tx.serialize().length,
    signerCount: tx.signatures.length, walletSignerIndex: 0,
    inputMint: usdcMint, outcomeMint: market[side],
    staticAccounts: message.staticAccountKeys.map(account => account.toBase58()),
    lookupTables: message.addressTableLookups.map(table => ({
      address: table.accountKey.toBase58(),
      writable: Array.from(table.writableIndexes),
      readonly: Array.from(table.readonlyIndexes),
    })), instructions, swapTerms}

}

export async function worldOpenPositionValue(wallet: string) {
  const key = new PublicKey(wallet)
  const url = new URL('/api/v1/positions', metadataApi)
  url.searchParams.set('wallet', key.toBase58())
  const {positions} = await readWorld(url)
  if (!Array.isArray(positions)) throw Error('Missing positions.')
  const items=positions.map(position=>({
    id:position.outcomeMint,ticker:position.marketTicker,size:position.size,title:position.marketTitle,side:position.outcome,
    usd:position.settlementMint===settlementMint?worldDollars(position.marketValueUsd):null
  }))
  return {items,valueUsd:items.every(p=>p.usd!==null)?items.reduce((sum,p)=>sum+p.usd!,0):null}
}

function worldDollars(raw:unknown){
  if(typeof raw!=='string'||!/^\d+(?:\.\d+)?$/.test(raw))return null
  const value=Number(raw)/1e6
  return Number.isFinite(value)?value:null
}

export async function worldRecentActivity(wallet:string){
  const url=new URL('/api/v1/activity',metadataApi)
  url.search=new URLSearchParams({wallet:new PublicKey(wallet).toBase58(),limit:'25'}).toString()
  const {activity}=await readWorld(url)
  if(!Array.isArray(activity))throw Error('Missing activity.')
  return {items:activity.map(row=>({
    id:row.signature+':'+row.eventIndex,title:row.marketTitle,side:row.side,time:row.blockTimestamp,
    usd:row.settlementMint===settlementMint?worldDollars(row.totalUsd):null
  }))}
}

type MarketCard={series:string;ticker:string;asset:string;minutes:number;opensAt:number;closesAt:number;yesAsk:string|null;noAsk:string|null}
let board: {until:number;cards:MarketCard[]}|undefined
let pendingBoard: Promise<MarketCard[]>|undefined
async function readCryptoBoard(){
  const cards=new Map<string,MarketCard>()
  const seen=new Set<string>()
  let cursor=''
  do{
    const url=new URL('/api/v1/events',metadataApi)
    url.search=new URLSearchParams({category:'Crypto',status:'active',withNestedMarkets:'true',limit:'200',...(cursor?{cursor}:{})}).toString()
    const page=await readWorld(url)
    if(!Array.isArray(page.events))throw Error('Market list unavailable.')
    const now=Date.now()/1000
    for(const event of page.events){
      const match=/^WX(BTC|ETH|SOL|HYPE|XRP)([1-9][0-9]{0,4})M$/.exec(event.seriesTicker)
      if(!match)continue
      for(const m of event.markets??[]){
        const minutes=Number(match[2])
        if(m.status!=='active'||m.openTime>now||m.closeTime<=now||m.closeTime-m.openTime!==60*minutes||
           !m.ticker?.startsWith(event.seriesTicker+'-')||!m.accounts?.[settlementMint]?.yesMint||!m.accounts?.[settlementMint]?.noMint)continue
        cards.set(m.ticker,{series:event.seriesTicker,ticker:m.ticker,asset:match[1],minutes,opensAt:m.openTime,closesAt:m.closeTime,yesAsk:m.yesAsk??null,noAsk:m.noAsk??null})
      }
    }
    cursor=page.cursor||''
    if(cursor&&seen.has(cursor))throw Error('Incomplete market list.')
    seen.add(cursor)
  }while(cursor)
  return Array.from(cards.values()).sort((a,b)=>a.minutes-b.minutes||a.asset.localeCompare(b.asset))
}
export async function cryptoMarketCards(){
  if(board&&Date.now()<board.until)return board.cards.filter(card=>card.closesAt*1000>Date.now())
  if(!pendingBoard)pendingBoard=readCryptoBoard().then(cards=>{
    board={until:Math.min(Date.now()+10000,...cards.map(card=>card.closesAt*1000)),cards}
    return cards
  }).finally(()=>{pendingBoard=undefined})
  return pendingBoard
}
