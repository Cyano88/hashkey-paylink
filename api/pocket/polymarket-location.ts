import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import type {Request} from 'express'

// Network location only. Venue restrictions and account eligibility still apply.
// https://docs.polymarket.com/api-reference/geoblock (2026-12-27)
const blocked=new Set(['IR','SY','CU','KP','UA-43','UA-14','UA-09'])
const closeOnly=new Set(('AR AU BY BE BI BR CA-BC CA-ON CA-AB CA-QC CF CD ET FR DE IQ IT LB LY MM NZ NI PL RU SG SO SK SI SS SD TW TH GB US UM VE YE ZW').split(' '))
// Mirror the frontend restrictions for this consumer UI. There are no sports markets here.
const consumerCloseOnly=new Set(['IE','JP','NL','KR'])
const canada=new Set('AB BC MB NB NL NS NT NU ON PE QC SK YT'.split(' '))
const ukraine=new Set('05 07 09 12 14 18 21 23 26 30 32 35 40 43 46 48 51 53 56 59 61 63 65 68 71 74 77'.split(' '))
const countries=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'})
export function locationDecision(country:string,region:string){
 if(!/^[A-Z]{2}$/.test(country)||!countries.of(country)||['XX','ZZ','EU','UN','EZ','XA','XB','QO'].includes(country))return 'unknown'
 if(country==='CA'&&!canada.has(region)||country==='UA'&&!ukraine.has(region))return 'unknown'
 const place=country+'-'+region
 if(blocked.has(country)||blocked.has(place))return 'blocked'
 if(closeOnly.has(country)||closeOnly.has(place)||consumerCloseOnly.has(country))return 'closeOnly'
 return 'pass'
}

export function marketLocation(req:Request,secret=process.env.POCKET_PM_EDGE_SECRET,now=Date.now()){
 const country=req.get('x-pocket-pm-country')||'',region=req.get('x-pocket-pm-region')||''
 const stamp=req.get('x-pocket-pm-time')||'',proof=req.get('x-pocket-pm-proof')||''
 const path=req.originalUrl,auth=req.get('authorization')||''
 if(req.method!=='POST'||path!=='/api/circle-solana-email'||!secret||secret.length<32||!auth||
   !/^\d{13}$/.test(stamp)||Math.abs(now-Number(stamp))>30000||!/^[0-9a-f]{64}$/.test(proof)||
   !/^[A-Z]{2}$/.test(country)||!/^[A-Z0-9]{0,3}$/.test(region))return 'unknown'
 const nonce=req.get('x-pocket-pm-nonce')||''
 if(!/^[a-f0-9]{32}$/.test(nonce)||!req.body?.marketOrder)return 'unknown'
 const payment=req.get('x-pocket-payment-approval')||''
 const payload=JSON.stringify(['pm-location-v2',req.method,path,nonce,auth,payment,req.body])
 const digest=createHash('sha256').update(payload).digest('hex')
 const data=['pm-location-v2',country,region,stamp,digest].join('\n')
 const expected=createHmac('sha256',secret).update(data).digest()
 if(!timingSafeEqual(expected,Buffer.from(proof,'hex')))return 'unknown'
 return locationDecision(country,region)
}

export function permitted(location:ReturnType<typeof locationDecision>,side:'BUY'|'SELL'){
 return location==='pass'||location==='closeOnly'&&side==='SELL'
}
