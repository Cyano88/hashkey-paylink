import {baseStocks} from './base-stock-assets.js'

const addresses=Object.values(baseStocks).map(stock=>stock.address)
type Mark={usd:number;change:number|null;volume:number|null;fetchedAt:number;lastTradeAt:number}
type Marks=Record<string,Mark>
function decimal(value:unknown){
  if(typeof value!=='string'&&typeof value!=='number')return null
  return /^-?\d+(\.\d+)?$/.test(String(value))&&Number.isFinite(Number(value))?Number(value):null
}
function fields(value:unknown):Record<string,unknown>{
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
}
export function parseBaseStockPrices(body:unknown,now:number):Marks{
  const data=fields(fields(body).data)
  if(data.type!=='simple_token_price')throw Error('Unexpected Base stock data')
  const attrs=fields(data.attributes),out:Marks={}
  if(!attrs.token_prices||typeof attrs.token_prices!=='object'||Array.isArray(attrs.token_prices))throw Error('Invalid token prices')
  for(const address of addresses){
    const field=(name:string)=>decimal(fields(attrs[name])[address])
    const usd=field('token_prices'),seconds=field('last_trade_timestamp'),volume=field('h24_volume_usd')
    if(usd===null||usd<=0||seconds===null||!Number.isSafeInteger(seconds)||seconds<=0||seconds*1000>now+5000)continue
    out[address]={usd,volume:volume!==null&&volume>=0?volume:null,change:field('h24_price_change_percentage'),fetchedAt:now,lastTradeAt:seconds*1000}
  }
  return out
}

// Cache each batch independently. A trade timestamp is distinct from a successful refresh.
function stockBatch(batch:string[],ttl:number,request:typeof fetch,now:()=>number){
  const saved:Marks={}
  let unavailable=true
  let pending:Promise<void>|undefined,next=0
  return async(key:string):Promise<{display:Marks;live:Marks;unavailable:string[]}>=>{
    if(!key.trim())return {display:{},live:{},unavailable:batch}
    if(!pending&&now()>=next){
      next=now()+ttl
      pending=(async()=>{
        const response=await request('https://pro-api.coingecko.com/api/v3/onchain/simple/networks/base/token_price/'+batch.join(',')+
          '?include_24hr_vol=true&include_24hr_price_change=true&include_inactive_source=true',{
            headers:{'x-cg-pro-api-key':key.trim()},redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'})
        if(!response.ok)throw Error('Base prices unavailable')
        const marks=parseBaseStockPrices(await response.json(),now())
        for(const [address,mark] of Object.entries(marks)){
          if(!batch.includes(address))continue
          if(!saved[address]||mark.lastTradeAt>=saved[address].lastTradeAt)saved[address]=mark
        }
        unavailable=false
      })().catch(()=>{unavailable=true;next=now()+60000}).finally(()=>{pending=undefined})
    }
    await pending
    const display:Marks={},live:Marks={}
    const at=now()
    for(const [address,mark] of Object.entries(saved)){
      if(at-mark.lastTradeAt<86400000)display[address]={...mark}
      if(at-mark.fetchedAt<60000&&at-mark.lastTradeAt<60000)live[address]={...mark}
    }
    return {display,live,unavailable:unavailable?batch:[]}
  }
}
export function baseStockFeed(request:typeof fetch=fetch,now=Date.now){
  // One hot batch for the featured list. Reuse the long tail across all viewers.
  const groups=Array.from({length:Math.ceil(addresses.length/80)},(_,i)=>
    stockBatch(addresses.slice(i*80,i*80+80),i===0?30000:240000,request,now))
  return async(key:string,held?:readonly string[])=>{
    const wanted=held&&new Set(held)
    const selected=wanted?groups.filter((_,i)=>addresses.slice(i*80,i*80+80).some(a=>wanted.has(a))):groups
    const parts=await Promise.all(selected.map(group=>group(key)))
    const display:Marks={},live:Marks={}
    for(const part of parts){Object.assign(display,part.display);Object.assign(live,part.live)}
    return {display,live,unavailable:parts.flatMap(part=>part.unavailable)}
  }
}
const current=baseStockFeed()
export const readBaseStockPrices=(held?:readonly string[])=>current(process.env.COINGECKO_PRO_API_KEY??'',held)

type Reference={usd:number;change:number|null;updatedAt:number}
export function parseReferences(data:unknown,batch:string[],now:number){
  const output:Record<string,Reference>={}
  for(const address of batch){
    const row=fields(fields(data)[address])
    const usd=decimal(row.usd),seconds=decimal(row.last_updated_at)
    if(!usd||usd<=0||!seconds||!Number.isSafeInteger(seconds)||seconds*1000>now+5000||now-seconds*1000>=86400000)continue
    output[address]={usd,updatedAt:seconds*1000,change:decimal(row.usd_24h_change)}
  }
  return output
}
let refs:Record<string,Reference>={},nextRef=0,fetching:Promise<void>|undefined
async function referencePrices(){
  const token=process.env.COINGECKO_PRO_API_KEY?.trim()
  if(!token)return {}
  if(!fetching&&Date.now()>=nextRef){
    nextRef=Date.now()+180000
    fetching=Promise.allSettled([addresses.slice(0,125),addresses.slice(125)].filter(b=>b.length).map(async batch=>{
      const url='https://pro-api.coingecko.com/api/v3/simple/token_price/base?vs_currencies=usd&include_24hr_change=true&include_last_updated_at=true&contract_addresses='+batch.join(',')
      const response=await fetch(url,{redirect:'error',headers:{'x-cg-pro-api-key':token},signal:AbortSignal.timeout(4800)})
      if(response.ok)Object.assign(refs,parseReferences(await response.json(),batch,Date.now()))
    })).then(()=>{fetching=undefined})
  }
  await fetching
  return refs
}

export async function baseMarkets(feed=readBaseStockPrices,fallback:()=>Promise<Record<string,Reference>>=referencePrices) {
  const [{display,unavailable=[]},references]=await Promise.all([feed(),fallback()])
  return Object.entries(baseStocks).map(([symbol,stock])=>{
    const mark=display[stock.address],ref=references[stock.address]
    if(!mark&&ref&&Date.now()-ref.updatedAt<86400000){
      return {symbol,priceStatus:"reference",usd:ref.usd,change:ref.change,volume:null,lastTradeAt:null,updatedAt:ref.updatedAt}
    }
    return {symbol,priceStatus:unavailable.includes(stock.address)?'unavailable':mark?'priced':'no_recent_trade',usd:mark?.usd??null,change:mark?.change??null,volume:mark?.volume??null,lastTradeAt:mark?.lastTradeAt??null}
  })
}
