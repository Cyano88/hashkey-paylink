import {createHmac,timingSafeEqual} from 'node:crypto'
import type {RequestHandler} from 'express'

// Network location only. Account and product eligibility are independent.
const restrictedRegions=new Set(['US','AS','GU','MP','PR','UM','VI','KP','IR','MM'])
const regions=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'})
export function stockLocation(country:string){
 if(restrictedRegions.has(country))return 'restricted'
 if(!/^[A-Z]{2}$/.test(country)||['XX','ZZ','EU','UN','EZ','XA','XB','QO'].includes(country)||
   !regions.of(country))return 'unknown'
 return 'pass'
}

export function stockLocationGuard(kind:'quote'|'order'|'legacy'):RequestHandler{
 return (req,res,next)=>{
  if(kind==='order'&&['status','cancel','check'].includes(req.body?.action))return next()
  if(kind==='legacy'&&(req.method==='GET'||req.body?.action==='verify'))return next()
  res.setHeader('Cache-Control','private, no-store')
  const unavailable=()=>res.status(503).json({ok:false,state:'location-unavailable',executable:false,
    error:'We could not verify your location. Try again.'})
  const secret=process.env.POCKET_STOCK_EDGE_SECRET
  const country=req.get('x-pocket-stock-region')||''
  const stamp=req.get('x-pocket-stock-time')||''
  const proof=req.get('x-pocket-stock-proof')||''
  if(!secret||secret.length<32||!/^\d{13}$/.test(stamp)||Math.abs(Date.now()-Number(stamp))>30000||
     !/^[a-f0-9]{64}$/.test(proof)||!/^[A-Z]{2}$/.test(country))return unavailable()
  const payload=[req.method,req.originalUrl.split('?')[0],country,stamp,req.get('authorization')||''].join('\n')
  const expected=createHmac('sha256',secret).update(payload).digest()
  if(!timingSafeEqual(expected,Buffer.from(proof,'hex')))return unavailable()
  const location=stockLocation(country)
  if(location==='unknown')return unavailable()
  if(location==='restricted')return res.status(403).json({ok:false,state:'region-restricted',executable:false,
    error:'Stock trading is unavailable in your region.'})
  return next()
 }
}
