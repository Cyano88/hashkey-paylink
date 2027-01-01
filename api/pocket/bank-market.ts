import {bankRateDeadline} from './bank-rate-deadline.js'
type Row = Record<string, unknown>
const ttl = 30_000
const decimal = (x:unknown) => typeof x==='string' && /^\d+(?:\.\d+)?$/.test(x) && Number.isFinite(Number(x)) ? Number(x) : 0

export function bankBand(rows:Row[], fiat:string, token:string) {
  let lowest: number | undefined
  for (const row of rows) {
    if (row?.network!=='base' || row.token!==token || row.fiat!==fiat || row.side!=='sell' || row.balanceCurrency!==fiat) continue
    const min=decimal(row.min), rate=decimal(row.rate)
    if (!min || !rate || !/^\d+(?:\.\d{1,6})?$/.test(String(row.min)) || decimal(row.max)<min) continue
    const scale=fiat==='UGX'?1:100
    const payout=Math.ceil(min*rate*scale-1e-9)/scale
    if (decimal(row.balance)<payout || payout/rate>decimal(row.max)) continue
    if (lowest===undefined || min<lowest) lowest=min
  }
  return lowest?.toFixed(6).replace(/\.?0+$/, '')
}

export function createBankMarketReader(fetcher:typeof fetch=fetch, now=Date.now) {
  let pending:Promise<Row[]>|undefined
  let saved:Row[]=[]
  let expires=0
  return async (fiat:string,token:string) => {
    if(now()>=expires) {
      pending ??= (async()=>{
        const base=(process.env.PAYCREST_API_BASE??'https://api.paycrest.io').replace(/\/+$/,'')
        const body=await bankRateDeadline(2200,async signal=>{
          const response=await fetcher(base+'/v2/markets',{signal})
          if(!response.ok) throw Error('Market unavailable')
          return response.json()
        })
        const at=Date.parse(body?.data?.asOf)
        if(body?.status!=='success'||!Array.isArray(body.data?.book)||!Number.isFinite(at)||Math.abs(now()-at)>60_000) throw Error('Market unavailable')
        expires=Math.min(now()+ttl,at+60_000)
        return saved=body.data.book
      })().catch(()=>{expires=now()+5000;return saved=[]}).finally(()=>{pending=undefined})
      await pending
    }
    return bankBand(saved,fiat,token)
  }
}
export const readBankBand=createBankMarketReader()
