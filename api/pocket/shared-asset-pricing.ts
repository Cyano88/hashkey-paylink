import {createHmac} from 'node:crypto'
import {POCKET_EURC} from '../../src/pocket/lib/pocketEurc.js'
import {okxCredentials} from './xstocks-swap-provider.js'
import {providerUsageFetch} from './provider-usage.js'
import {createSpotBatch,sharedSpotBatch} from './market-tape.js'

const native='0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
const assets=[
 {symbol:'ETH',chainIndex:'1',tokenContractAddress:native},
 {symbol:'SOL',chainIndex:'501',tokenContractAddress:'11111111111111111111111111111111'},
 {symbol:'EURC',chainIndex:'8453',tokenContractAddress:POCKET_EURC.base.address},
 {symbol:'POL',chainIndex:'137',tokenContractAddress:native}
]
type Quote={usd:number;observedAt:number}
// Public display only. Never use for fees, executable quotes, limits or authorization.
export function createSharedAssetPricing(fetcher=fetch,now=Date.now,backup=createSpotBatch(now)){
 const prices=new Map<string,Quote>()
 let next=0,request:Promise<void>|undefined
 const fresh=(time:number)=>Number.isSafeInteger(time)&&time>now()-60000&&time<=now()+5000
 async function refresh(){
  const c=okxCredentials()
  if(!c.key||!c.secret||!c.passphrase)return
  const path='/api/v6/dex/market/price',timestamp=new Date(now()).toISOString()
  const body=JSON.stringify(assets.map(({chainIndex,tokenContractAddress})=>({chainIndex,tokenContractAddress})))
  const signature=createHmac('sha256',c.secret).update(timestamp+'POST'+path+body).digest('base64')
  const response=await providerUsageFetch({feature:'balance-display',network:'multi',operation:'price'},fetcher)(
   'https://web3.okx.com'+path,{method:'POST',headers:{'Content-Type':'application/json','OK-ACCESS-KEY':c.key,
    'OK-ACCESS-SIGN':signature,'OK-ACCESS-PASSPHRASE':c.passphrase,'OK-ACCESS-TIMESTAMP':timestamp},
    body,signal:AbortSignal.timeout(1800),redirect:'error'})
  if(!response.ok)return
  const result=await response.json()
  if(String(result?.code)!=='0'||!Array.isArray(result.data))return
  for(const {symbol,chainIndex,tokenContractAddress} of assets){
   const matches=result.data.filter((p:any)=>String(p?.chainIndex)===chainIndex&&typeof p.tokenContractAddress==='string'&&
    (chainIndex==='501'?p.tokenContractAddress:p.tokenContractAddress.toLowerCase())===tokenContractAddress)
   if(matches.length!==1)continue
   const row=matches[0],usd=Number(row.price),observedAt=Number(row.time)
   if(!['string','number'].includes(typeof row.price)||!Number.isFinite(usd)||usd<=0||!fresh(observedAt))continue
   if(observedAt>=(prices.get(symbol)?.observedAt??0))prices.set(symbol,{usd,observedAt})
  }
 }
 return async(symbol:string):Promise<Quote>=>{
  if(!assets.some(a=>a.symbol===symbol))throw Error('Unsupported display asset')
  if(!request&&now()>=next){
   next=now()+20000
   request=refresh().catch(()=>{}).finally(()=>{request=undefined})
  }
  await request
  const primary=prices.get(symbol)
  if(primary&&fresh(primary.observedAt))return primary
  if(symbol!=='POL'){
   const spot=(await backup(fetcher)).find(q=>q.asset===symbol)
   if(spot&&fresh(spot.time)&&Number.isFinite(spot.price)&&spot.price>0)return {usd:spot.price,observedAt:spot.time}
  }
  throw Error('Display price unavailable')
 }
}
export const sharedAssetPrice=createSharedAssetPricing(fetch,Date.now,sharedSpotBatch)
