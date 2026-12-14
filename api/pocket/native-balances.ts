import {providerUsageFetch,circleUsageOperation} from './provider-usage.js'
import {readDisplaySettlement,assertDisplaySnapshotCurrent} from './display-balance-settlement.js'
import {readDisplayNativeRpc} from './display-balance-rpc.js'
import {circleLinkKey,type CircleLinkRecord} from '../privy-circle-link.js'
import {createHmac} from 'node:crypto'
import {okxCredentials} from './xstocks-swap-provider.js'
import {pocketNativeOnNetwork,type PocketNativeBalance} from '../../src/pocket/lib/pocketNativeAssets.js'

const networks=['ethereum','base','arbitrum','polygon','solana'] as const
const chains={ethereum:'ETH',base:'BASE',arbitrum:'ARB',polygon:'MATIC',solana:'SOL'} as const
const priceAssets=[{symbol:'ETH',chainIndex:'1',tokenContractAddress:'0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'},{symbol:'POL',chainIndex:'137',tokenContractAddress:'0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'},{symbol:'SOL',chainIndex:'501',tokenContractAddress:'11111111111111111111111111111111'}] as const

/** Provider display reads only. Never feeds a payment quote or changes RPC use. */
export async function fetchCircleNativeBalance(link:CircleLinkRecord,fetcher=fetch,settlement=readDisplaySettlement) {
 const asset=pocketNativeOnNetwork(link.chain),chain=chains[link.chain as keyof typeof chains]
 const key=process.env.CIRCLE_API_KEY
 if(!asset||!chain||!key||key.startsWith('TEST_')||link.circleBlockchain!==chain)throw Error('Native balance unavailable.')
 const signal=AbortSignal.timeout(8000)
 const request=async(path:string)=>{const r=await providerUsageFetch({feature:'balance-display',network:link.chain,operation:circleUsageOperation(path)},fetcher)('https://api.circle.com'+path,{headers:{Authorization:'Bearer '+key},signal,redirect:'error'});if(!r.ok)throw Error('Native balance unavailable.');return {body:await r.json(),next:/;\s*rel="next"/.test(r.headers.get('link')||'')}}
 const path='/v1/w3s/wallets/'+encodeURIComponent(link.circleWalletId)
 const settledAt=await settlement(link,{native:true,symbol:asset.symbol})
 // Fetch identity and first balance page together; publish only after both validate.
 const [{body:{data:{wallet}={}}},firstPage]=await Promise.all([request(path),request(path+'/balances?'+new URLSearchParams({includeAll:'true',pageSize:'50'}))])
 const same=(a:string,b:string)=>link.chain==='solana'?a===b:a.toLowerCase()===b.toLowerCase()
 if(!wallet||wallet.id!==link.circleWalletId||wallet.blockchain!==chain||typeof wallet.address!=='string'||!same(wallet.address,link.circleWalletAddress))throw Error('Wallet binding changed.')
 let cursor='',found:number|undefined
 const seen=new Set<string>()
 for(let page=0;page<10;page++){
  const {body,next}=page===0?firstPage:await request(path+'/balances?'+new URLSearchParams({includeAll:'true',pageSize:'50',...(cursor?{pageAfter:cursor}:{})}))
  const rows=body?.data?.tokenBalances
  if(!Array.isArray(rows))throw Error('Incomplete native balance.')
  for(const row of rows){
   if(row?.token?.isNative!==true)continue
   const token=row.token
   if(found!==undefined||token.blockchain!==chain||token.decimals!==asset.decimals||!([asset.symbol,...(asset.symbol==='POL'?['MATIC']:[])] as string[]).includes(token.symbol)||typeof row.amount!=='string'||!new RegExp('^\\d{1,78}(?:\\.\\d{1,'+asset.decimals+'})?$').test(row.amount))throw Error('Invalid native balance.')
   found=Number(row.amount)
   assertDisplaySnapshotCurrent(row.updateDate,settledAt)
   if(!Number.isFinite(found)||found<0)throw Error('Invalid native amount.')
  }
  if(!next){if(found===undefined)assertDisplaySnapshotCurrent(undefined,settledAt);return found??0}
  const last=rows.at(-1)?.token?.id
  if(typeof last!=='string'||seen.has(last))throw Error('Incomplete native balance.')
  seen.add(last);cursor=last
 }
 throw Error('Incomplete native balance.')
}

// The route is display-only. Bound each wait without abandoning the shared
// provider job: a late success warms the cache instead of spawning another RPC.
async function within<T>(work:Promise<T>,ms:number):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined
 try{return await Promise.race([work,new Promise<never>((_,reject)=>{
  timer=setTimeout(()=>reject(Error('Native balance unavailable.')),ms)
 })])}finally{clearTimeout(timer)}
}
export function createNativeBalanceReader(read=fetchCircleNativeBalance,fetcher=fetch,now=Date.now,waitMs=4500) {
 const failedUntil=new Map<string,number>()
 const cache=new Map<string,{at:number;quantity:number}>(),pending=new Map<string,Promise<number>>()
 let prices:{at:number;values:Partial<Record<string,number>>}|undefined,pricePending:Promise<Partial<Record<string,number>>>|undefined
 const readPrices=async()=>{
  if(prices&&now()-prices.at<60000)return prices.values
  if(pricePending)return pricePending
  pricePending=(async()=>{try{
   const c=okxCredentials();if(!c.key||!c.secret||!c.passphrase)throw Error('Price unavailable')
   const path='/api/v6/dex/market/price',body=JSON.stringify(priceAssets.map(({chainIndex,tokenContractAddress})=>({chainIndex,tokenContractAddress}))),timestamp=new Date(now()).toISOString()
   const signature=createHmac('sha256',c.secret).update(timestamp+'POST'+path+body).digest('base64')
   const r=await providerUsageFetch({feature:'balance-display',network:'multi',operation:'price'},fetcher)('https://web3.okx.com'+path,{method:'POST',headers:{'Content-Type':'application/json','OK-ACCESS-KEY':c.key,'OK-ACCESS-SIGN':signature,'OK-ACCESS-PASSPHRASE':c.passphrase,'OK-ACCESS-TIMESTAMP':timestamp},body,signal:AbortSignal.timeout(5000),redirect:'error'})
   if(!r.ok)throw Error('Price unavailable')
   const b=await r.json(),values:Partial<Record<string,number>>={}
   if(String(b.code)!=='0'||!Array.isArray(b.data))throw Error('Price unavailable')
   for(const asset of priceAssets){const matches=b.data.filter((p:any)=>String(p.chainIndex)===asset.chainIndex&&p.tokenContractAddress===asset.tokenContractAddress);if(matches.length!==1)continue;const p=matches[0],usd=Number(p.price),time=Number(p.time);if(Number.isFinite(usd)&&usd>0&&Number.isFinite(time)&&now()-time<60000&&time<=now()+5000)values[asset.symbol]=usd}
   prices={at:now(),values};return values
  }catch{return {}}})().finally(()=>{pricePending=undefined})
  return pricePending
 }
 return async(userId:string,readLink:(key:string)=>Promise<CircleLinkRecord|null>):Promise<PocketNativeBalance[]>=>{
  const began=Date.now()
  const market=within(readPrices(),waitMs).catch(():Partial<Record<string,number>>=>({}))
  return Promise.all(networks.map(async network=>{
   const asset=pocketNativeOnNetwork(network)!,base={network,symbol:asset.symbol,observedAt:now()};let address:string|null=null
   let stage="link",linkMs=0,quantityMs=0
   try{
    const link=await within(readLink(circleLinkKey(userId,network,'payment')),Math.min(waitMs,2000))
    linkMs=Date.now()-began
    if(!link)return {...base,address:null,quantity:0,valueUsd:0,status:'ok' as const}
    if(link.privyUserId!==userId||link.chain!==network||(link.purpose??'payment')!=='payment')throw Error('Wallet owner changed')
    address=link.circleWalletAddress
    stage="quantity"
    const key=JSON.stringify([userId,network,link.circleWalletId,address,link.updatedAt]),old=cache.get(key)
    let quantity:number
    if(old&&now()-old.at<30000)quantity=old.quantity
    else{
     if((failedUntil.get(key)??0)>now())throw Error('Native balance cooling down.')
     let work=pending.get(key)
     if(!work){
      work=read(link).then(quantity=>{
       if(!Number.isFinite(quantity)||quantity<0)throw Error('Invalid native balance')
       failedUntil.delete(key)
       cache.set(key,{at:now(),quantity})
       if(cache.size>500)cache.delete(cache.keys().next().value!)
       return quantity
      }).catch(error=>{
       failedUntil.set(key,now()+15000)
       if(failedUntil.size>500)failedUntil.delete(failedUntil.keys().next().value!)
       throw error
      }).finally(()=>pending.delete(key))
      pending.set(key,work)
     }
     quantity=await within(work,waitMs)
    }
    quantityMs=Date.now()-began-linkMs
    stage="price"
    const price=quantity===0?undefined:(await market)[asset.symbol]
    const elapsedMs=Date.now()-began
    if(elapsedMs>=2500||(quantity>0&&!price))console.warn('[pocket-native-timing]',{network,linkMs,quantityMs,priceWaitMs:elapsedMs-linkMs-quantityMs,missingPrice:quantity>0&&!price})
    return {...base,address,quantity,valueUsd:quantity===0?0:price?quantity*price:null,status:'ok' as const}
   }catch{
    if(Date.now()-began>=1500)console.warn('[pocket-native-delay]',{network,stage,ms:Date.now()-began})
    return {...base,address,quantity:null,valueUsd:null,status:'error' as const}}
  }))
 }
}
export const readPocketNativeBalances=createNativeBalanceReader(async link=>{
 try{return await fetchCircleNativeBalance(link)}catch{return readDisplayNativeRpc(link)}
})
