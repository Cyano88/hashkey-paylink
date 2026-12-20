import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {isIP} from 'node:net'
import type {RequestHandler} from 'express'
import {queryDurablePostgres} from '../render-durable-store.js'
import {stockLocation} from './stock-location.js'

const audience='pocket-stock-location-v1'
const path='/api/pocket/stocks/base/cash-buy'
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

export function stockPurchaseLocation(consume=claim):RequestHandler{
 return async(req,res,next)=>{
  res.setHeader('Cache-Control','private, no-store')
  const unavailable=()=>res.status(503).json({state:'location-unavailable',executable:false})
  const body=req.body
  if(body?.action==='status'&&typeof body.orderId==='string'&&Object.keys(body).length===2)return next()
  if(req.method!=='POST'||req.originalUrl!==path||!['review','confirm'].includes(body?.action))return unavailable()
  const {locationProof,...order}=body
  const {nonce,country,issuedAt,signature}=locationProof||{}
  const secret=process.env.POCKET_STOCK_LOCATION_V1
  const auth=req.get('authorization'),payment=req.get('x-pocket-payment-approval')||''
  const ip=req.ip?.replace(/^::ffff:(?=\d+\.)/i,'')
  if(!secret||!/^[0-9a-f]{64}$/.test(secret)||!ip||!isIP(ip)||!auth?.startsWith('Bearer ')||
     typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce)||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||
     !Number.isSafeInteger(issuedAt)||issuedAt>Date.now()+5000||issuedAt<Date.now()-30000||
     typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))return unavailable()
  const digest=createHash('sha256').update(JSON.stringify([audience,'POST',path,nonce,auth,payment,order])).digest('hex')
  const expected=createHmac('sha256',secret).update(JSON.stringify([audience,digest,country,issuedAt,ip])).digest()
  if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return unavailable()
  const region=stockLocation(country)
  if(region==='unknown')return unavailable()
  if(region==='restricted')return res.status(403).json({state:'region-restricted',executable:false})
  try{
   if(!await consume(digest,issuedAt)||Date.now()>issuedAt+30000)return unavailable()
  }catch{return unavailable()}
  req.body=order
  return next()
 }
}
