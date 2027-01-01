import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {BlockList,isIP} from 'node:net'
import type {Request,RequestHandler} from 'express'
import {queryDurablePostgres} from '../render-durable-store.js'
import {stockLocation} from './stock-location.js'

// Only walk past a verified Cloudflare hop on this route. Never trust a
// caller-supplied leftmost XFF entry. https://www.cloudflare.com/ips/
const edge=new BlockList()
for(const cidr of [
 '173.245.48.0/20','103.21.244.0/22','103.22.200.0/22','103.31.4.0/22',
 '141.101.64.0/18','108.162.192.0/18','190.93.240.0/20','188.114.96.0/20',
 '197.234.240.0/22','198.41.128.0/17','162.158.0.0/15','104.16.0.0/13',
 '104.24.0.0/14','172.64.0.0/13','131.0.72.0/22','2400:cb00::/32',
 '2606:4700::/32','2803:f800::/32','2405:b500::/32','2405:8100::/32',
 '2a06:98c0::/29','2c0f:f248::/32'
]){
 const [net,bits]=cidr.split('/')
 edge.addSubnet(net,Number(bits),isIP(net)===6?'ipv6':'ipv4')
}
function clientAddress(req:Request){
 const peer=req.ip?.replace(/^::ffff:(?=\d+\.)/i,'')
 if(!peer||!isIP(peer))return
 if(!edge.check(peer,isIP(peer)===6?'ipv6':'ipv4'))return peer
 const hops=req.get('x-forwarded-for')?.split(',').map(v=>v.trim())
 const client=req.get('cf-connecting-ip')
 if(client&&isIP(client)&&hops?.at(-1)===peer&&hops.at(-2)===client)return client
 return peer
}

const audience='pocket-stock-location-v1'
const paths={withdraw:'/api/pocket/stocks/base/withdraw',buy:'/api/pocket/stocks/base/buy-preview',sell:'/api/pocket/stocks/base/sell-preview',order:'/api/pocket/stocks/base/order'}
let ready:Promise<unknown>|undefined
async function claim(digest:string,issuedAt:number){
 ready??=queryDurablePostgres('CREATE TABLE IF NOT EXISTS pocket_stock_locations (digest text PRIMARY KEY, expires_at timestamptz NOT NULL)').catch(e=>{ready=undefined;throw e})
 await ready
 const result=await queryDurablePostgres(
  'WITH cleanup AS (DELETE FROM pocket_stock_locations WHERE expires_at < now()) '+
  'INSERT INTO pocket_stock_locations (digest,expires_at) SELECT $1, to_timestamp($2::double precision/1000)+interval \'35 seconds\' '+
  'WHERE to_timestamp($2::double precision/1000) BETWEEN clock_timestamp()-interval \'30 seconds\' AND clock_timestamp()+interval \'5 seconds\' '+
  'ON CONFLICT DO NOTHING RETURNING digest',[digest,issuedAt])
 return result.rowCount===1
}

export function stockPurchaseLocation(consume=claim,route:keyof typeof paths="buy"):RequestHandler{
 return async(req,res,next)=>{
  res.setHeader('Cache-Control','private, no-store')
  const unavailable=()=>res.status(503).json({state:'location-unavailable',executable:false})
  const body=req.body
  const path=paths[route]
  if(req.method!=='POST'||req.originalUrl!==path||!body||typeof body!=='object'||Array.isArray(body))return unavailable()
  if(route==='withdraw'&&body.action==='check')return next()
  if(route==='withdraw'&&!['review','confirm'].includes(body.action))return unavailable()
  if(route==='order'&&['status','check','cancel'].includes(body.action))return next()
  if(route==='order'&&!['confirm','signed'].includes(body.action)||
     route!=='order'&&route!=='withdraw'&&body.action!==undefined)return unavailable()
  const {locationProof,...order}=body
  const {nonce,country,issuedAt,signature}=locationProof||{}
  const secret=process.env.POCKET_STOCK_LOCATION_V1
  const auth=req.get('authorization'),payment=req.get('x-pocket-payment-approval')||''
  const ip=clientAddress(req)
  if(!secret||!/^[0-9a-f]{64}$/.test(secret)||!ip||!isIP(ip)||!auth?.startsWith('Bearer ')||
     typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||
     !Number.isSafeInteger(issuedAt)||issuedAt>Date.now()+5000||issuedAt<Date.now()-30000||
     typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))return unavailable()
  const digest=createHash('sha256').update(JSON.stringify([audience,'POST',path,nonce,auth,payment,order])).digest('hex')
  const expected=createHmac('sha256',secret).update(JSON.stringify([audience,digest,country,issuedAt,ip])).digest()
  if(!timingSafeEqual(expected,Buffer.from(signature,'hex'))){
   const cf=req.get('cf-connecting-ip')
   const hops=req.get('x-forwarded-for')?.split(',').map(v=>v.trim())
   console.warn('[stock-location] mismatch',{hops:hops?.length,edgePeer:edge.check(ip,isIP(ip)===6?'ipv6':'ipv4'),
    cfMatches:cf===ip,cfPrevious:!!cf&&cf===hops?.at(-2),cfPresent:!!cf})
   return unavailable()
  }
  const region=stockLocation(country)
  if(region==='unknown')return unavailable()
  if(region==='restricted')return res.status(403).json({state:'region-restricted',executable:false})
  try{
   if(!await consume(digest,issuedAt)||Date.now()>issuedAt+30000)return unavailable()
  }catch{console.warn('[stock-location] replay store unavailable');return unavailable()}
  req.body=order
  return next()
 }
}
