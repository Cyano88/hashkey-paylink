import {generateJwt} from '@coinbase/cdp-sdk/auth'
import {isAddress,parseUnits,zeroAddress,type Address} from 'viem'
import {baseStocks} from './base-stock-assets.js'

const catalog=new Map(Object.entries(baseStocks).map(([symbol,stock])=>[stock.address.toLowerCase(),{symbol,...stock}] as const))
const host='api.cdp.coinbase.com'
function cursor(value:unknown,seen:Set<string>){
  if(value==null||value==='')return ''
  if(typeof value!=='string'||value.length>4096||seen.has(value))throw Error('Invalid Coinbase page')
  seen.add(value)
  return value
}
async function authorize(requestPath:string){
  const apiKeyId=process.env.POCKET_STOCKS_CDP_KEY_ID?.trim()
  const apiKeySecret=process.env.POCKET_STOCKS_CDP_KEY_SECRET?.trim()
  if(!apiKeyId||!apiKeySecret)throw Error('Stock balance configuration missing')
  return generateJwt({apiKeyId,apiKeySecret,requestMethod:'GET',requestHost:host,requestPath,expiresIn:60})
}

// CDP reports raw ERC-20 quantities. Never use a ticker to identify a contract.
export async function coinbaseStockUnits(wallet:Address,request=fetch,sign=authorize){
  if(!isAddress(wallet)||wallet===zeroAddress)throw Error('Invalid stock wallet')
  const path='/platform/v2/data/evm/token-balances/base/'+wallet.toLowerCase()
  const signal=AbortSignal.timeout(8500),seen=new Set<string>(),units=new Map<string,bigint>()
  const jwt=await sign(path)
  let page=''
  for(let i=0;i<20;i++){
    const query=new URLSearchParams({pageSize:'100'})
    if(page)query.set('pageToken',page)
    const response=await request('https://'+host+path+'?'+query,{redirect:'error',signal,cache:'no-store',headers:{Authorization:'Bearer '+jwt}})
    if(!response.ok)throw Error('Coinbase balance HTTP '+response.status)
    const data=await response.json()
    if(!Array.isArray(data?.balances))throw Error('Invalid balance page')
    for(const row of data.balances){
      const address=row?.token?.contractAddress
      if(row?.token?.network!=='base'||typeof address!=='string'||!/^0x[\da-f]{40}$/i.test(address))throw Error('Invalid Base token')
      const key=address.toLowerCase(),asset=catalog.get(key)
      if(!asset)continue
      const raw=row.amount?.amount
      if(units.has(key)||row.amount?.decimals!==asset.decimals||typeof raw!=='string'||!/^\d{1,78}$/.test(raw)||BigInt(raw)>=2n**256n)throw Error('Invalid stock units')
      units.set(key,BigInt(raw))
    }
    page=cursor(data.nextPageToken,seen)
    if(!page)return units
  }
  throw Error('Incomplete Coinbase portfolio')
}

// Public corporate-action ratios only. Execution still verifies the precise conversion.
export async function stockRatios(request=fetch){
  const signal=AbortSignal.timeout(8000),seen=new Set<string>(),values=new Map<string,bigint>()
  let page=''
  for(let i=0;i<8;i++){
    const query=new URLSearchParams({page_size:'500',include_zero_supply:'false'})
    if(page)query.set('page_token',page)
    const response=await request('https://api.coinbase.com/v1/tokenized-stocks?'+query,{redirect:'error',signal})
    if(!response.ok)throw Error('Stock metadata unavailable')
    const data=await response.json()
    if(!Array.isArray(data?.tokens))throw Error('Invalid stock metadata')
    for(const row of data.tokens){
      const address=String(row?.contract_address).toLowerCase(),asset=catalog.get(address)
      if(!asset||row.decimals!==asset.decimals||!Number.isFinite(row.multiplier)||row.multiplier<=0||row.multiplier>1e9)continue
      if(values.has(address))throw Error('Duplicate stock metadata')
      values.set(address,parseUnits(row.multiplier.toFixed(18),18))
    }
    page=cursor(data.next_page_token,seen)
    if(!page||values.size===catalog.size)return values
  }
  throw Error('Incomplete metadata')
}
let cache:{until:number;work:Promise<Map<string,bigint>>}|undefined
export function ratios(){
  if(!cache||cache.until<=Date.now()){
    const work=stockRatios()
    cache={until:Date.now()+60000,work}
    work.catch(()=>{if(cache?.work===work)cache.until=Date.now()+5000})
  }
  return cache.work
}
export async function coinbaseHoldings(wallet:Address,read=coinbaseStockUnits,metadata=ratios){
  const units=await read(wallet)
  const held=[...units].filter(([,value])=>value>0n)
  if(!held.length)return []
  const prices=await metadata().catch(()=>new Map<string,bigint>())
  return held.map(([key,units])=>{
    const asset=catalog.get(key)!,ratio=prices.get(key)
    return {asset,units,decimals:asset.decimals,shares:ratio?units*ratio/10n**18n:undefined}
  })
}
