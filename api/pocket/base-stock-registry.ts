type Entry={address:string;decimals:number;paused:boolean;funded:boolean}
export function registryReader(request:typeof fetch=fetch,now=Date.now){
  let next=0,task:Promise<Map<string,Entry>>|undefined
  async function load(){
    const result=new Map<string,Entry>(),seen=new Set<string>()
    const signal=AbortSignal.timeout(6500)
    let cursor=''
    do{
      if(seen.has(cursor)||seen.size>=30)throw Error('Invalid stock pagination')
      seen.add(cursor)
      const url=new URL('https://api.coinbase.com/v1/tokenized-stocks?include_zero_supply=false&page_size=100')
      if(cursor)url.searchParams.set('page_token',cursor)
      const response=await request(url.toString(),{signal,cache:'no-store',redirect:'error'})
      if(!response.ok)throw Error('Stock registry unavailable')
      const page=await response.json()
      if(!Array.isArray(page?.tokens)||!page.tokens.length||page.tokens.length>100)throw Error('Invalid stock list')
      for(const row of page.tokens){
        const flags=row.paused_features===undefined?[]:row.paused_features
        if(typeof row.symbol!=='string'||!row.symbol||result.has(row.symbol)||
          typeof row.contract_address!=='string'||!/^0x[0-9a-f]{40}$/i.test(row.contract_address)||
          !Number.isInteger(row.decimals)||!Array.isArray(flags)||!flags.every(Number.isInteger))
          throw Error('Invalid stock record')
        result.set(row.symbol,{address:row.contract_address.toLowerCase(),decimals:row.decimals,
          paused:flags.includes(0),funded:Number.isFinite(row.total_supply)&&row.total_supply>0})
      }
      cursor=page.next_page_token===undefined?'':page.next_page_token
      if(typeof cursor!=='string')throw Error('Invalid stock pagination')
    }while(cursor)
    return result
  }
  return ()=>{
    if(!task||now()>=next){
      next=now()+30000
      task=load()
    }
    return task
  }
}
const readRegistry=registryReader()
export async function stockStatus(symbol:string,stock:{address:string;decimals:number},read=readRegistry){
  try{
    const entry=(await read()).get(symbol)
    if(!entry||entry.address!==stock.address||entry.decimals!==stock.decimals||!entry.funded)return 'unavailable'
    return entry.paused?'paused':'active'
  }catch{return 'unavailable'}
}
