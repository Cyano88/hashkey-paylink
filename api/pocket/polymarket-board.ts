// Discovery only. Indicative book prices must never authorize an order.
const assets=['BTC','ETH','SOL','XRP','HYPE','ZEC']
export function intervals(now:number) {
  return [5,15,60].flatMap(minutes=>assets.map(asset=>{
    const opensAt=Math.floor(now/(minutes*60000))*minutes*60
    const series='PM'+asset+minutes+'M'
    return {asset,minutes,opensAt,closesAt:opensAt+minutes*60,series,ticker:series+'-'+opensAt,
      slug:asset.toLowerCase()+'-updown-'+(minutes===60?'1h':minutes+'m')+'-'+opensAt}
  }))
}
type Interval=ReturnType<typeof intervals>[number]
type Market={slug:string,version:string,active:boolean,closed:boolean,acceptingOrders:boolean,
  eventStartTime:string,endDate:string,conditionId:string,outcomes:string,positionIds:string[],
  question:string,description:string,orderMinSize:number,events:{slug:string,eventMetadata?:{priceToBeat?:number}}[]}
type Book={asset_id:string,market:string,timestamp:string,asks:{price:string,size:string}[]}
function parse(m:Market,i:Interval){
  if(m?.slug!==i.slug||m.version!=='v2'||m.active!==true||m.closed!==false||
    Date.parse(m.eventStartTime)!==i.opensAt*1000||Date.parse(m.endDate)!==i.closesAt*1000||
    !/^0x[0-9a-f]{64}$/i.test(m.conditionId)||!Array.isArray(m.positionIds)||m.positionIds.length!==2||
    !m.positionIds.every(id=>typeof id==='string'&&/^[1-9]\d{0,77}$/.test(id))||m.positionIds[0]===m.positionIds[1]||
    typeof m.question!=='string'||!m.question.trim()||typeof m.description!=='string'||!m.description.trim()||
    !Number.isFinite(m.orderMinSize)||m.orderMinSize<=0||!Array.isArray(m.events))return
  let labels:unknown
  try{labels=JSON.parse(m.outcomes)}catch{return}
  if(!Array.isArray(labels)||labels.length!==2||!labels.includes('Up')||!labels.includes('Down'))return
  const target=m.events.find(e=>e?.slug===i.slug)?.eventMetadata?.priceToBeat
  return {i,m,up:m.positionIds[labels.indexOf('Up')],down:m.positionIds[labels.indexOf('Down')],
    target:typeof target==='number'&&Number.isFinite(target)&&target>0?String(target):null}
}
function ask(book:Book|undefined,condition:string,now:number){
  if(!book||book.market!==condition||!Array.isArray(book.asks)||!/^\d{13}$/.test(book.timestamp)||
    now-Number(book.timestamp)>12000||Number(book.timestamp)>now+2000)return null
  let best=1
  for(const a of book.asks){
    if(!/^0\.\d{1,6}$/.test(a?.price)||!/^\d+(\.\d+)?$/.test(a?.size)||Number(a.size)<=0||Number(a.price)<=0)continue
    best=Math.min(best,Number(a.price))
  }
  return best===1?null:String(best)
}
async function list<T>(url:string,init:RequestInit,read:typeof fetch){
  const response=await read(url,{...init,signal:AbortSignal.timeout(4000)})
  if(!response.ok)throw Error('Market service unavailable')
  const rows=await response.json()
  if(!Array.isArray(rows))throw Error('Invalid market response')
  return rows as T[]
}
export async function loadBoard(read=fetch,clock=Date.now){
  const windows=intervals(clock()),query=new URLSearchParams()
  for(const i of windows)query.append('slug',i.slug)
  const rows=await list<Market>('https://gamma-api.polymarket.com/markets?'+query,{},read)
  const markets=windows.flatMap(i=>{
    const matches=rows.filter(m=>m?.slug===i.slug)
    const entry=matches.length===1&&parse(matches[0],i)
    return entry?[entry]:[]
  })
  if(!markets.length)throw Error('No current markets')
  const ids=markets.flatMap(x=>x.m.acceptingOrders===true?[x.up,x.down]:[])
  const books=ids.length?await list<Book>('https://clob.polymarket.com/books',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(ids.map(token_id=>({token_id})))},read):[]
  const byId=new Map(books.map(b=>[b?.asset_id,b]))
  const now=clock()
  return markets.filter(({i})=>i.closesAt*1000>now).map(({i,m,up,down,target})=>{
    const yesAsk=ask(byId.get(up),m.conditionId,now),noAsk=ask(byId.get(down),m.conditionId,now)
    const paused=m.acceptingOrders!==true||(!yesAsk&&!noAsk)
    return {...i,up,down,paused,yesAsk:paused?null:yesAsk,noAsk:paused?null:noAsk,
      target,title:m.question,rules:m.description,minimumShares:m.orderMinSize,conditionId:m.conditionId}
  })
}
type Board=Awaited<ReturnType<typeof loadBoard>>
export function boardReader(load=loadBoard,clock=Date.now){
  let cached:Board=[],until=0,pending:Promise<Board>|undefined
  return async()=>{
    if(clock()<until)return cached
    if(!pending){
      const start=clock()
      pending=load().then(entries=>{
        cached=entries
        until=Math.min(clock()+3000,(Math.floor(start/300000)+1)*300000,...entries.map(e=>e.closesAt*1000))
        return entries
      }).finally(()=>{pending=undefined})
    }
    return pending
  }
}
const board=boardReader()
// Resolve only this round. Never depend on other markets' books to submit.
// An order still requires fresh CLOB metadata and depth in checkDepth.
export function orderResolver(read=fetch,clock=Date.now){
 const cache=new Map<string,{until:number;task:Promise<NonNullable<ReturnType<typeof parse>>>}>()
 return async(ticker:string,outcome:'Up'|'Down')=>{
  const now=clock(),i=intervals(now).find(x=>x.ticker===ticker)
  if(!i||!['Up','Down'].includes(outcome))throw Error('Market closed')
  for(const [k,v] of cache)if(v.until<=now)cache.delete(k)
  let entry=cache.get(ticker)
  if(!entry){
   const task=list<Market>('https://gamma-api.polymarket.com/markets?slug='+i.slug,{cache:'no-store'},read).then(rows=>{
    const parsed=rows.length===1&&parse(rows[0],i)
    if(!parsed||parsed.m.acceptingOrders!==true)throw Error('Market closed')
    return parsed
   })
   entry={task,until:Math.min(i.closesAt*1000,now+3000)}
   cache.set(ticker,entry)
   void task.catch(()=>{if(cache.get(ticker)===entry)cache.delete(ticker)})
  }
  const {m,up,down}=await entry.task
  if(clock()>=i.closesAt*1000)throw Error('Market closed')
  return {condition:m.conditionId,asset:outcome==='Up'?up:down,other:outcome==='Up'?down:up,
   closesAt:i.closesAt,minimum:m.orderMinSize}
 }
}
export const resolveOutcome=orderResolver()
export async function marketView(query:Record<string,unknown>,get=board){
  if(Object.keys(query).some(k=>!['view','series','contract'].includes(k)))throw Object.assign(Error(),{status:400})
  if(query.view==='markets'){
    type Card=Pick<Board[number],'ticker'|'series'|'asset'|'minutes'|'opensAt'|'closesAt'|'yesAsk'|'noAsk'>
    const cards:Card[]=[],paused:Card[]=[]
    for(const {ticker,series,asset,minutes,opensAt,closesAt,yesAsk,noAsk,paused:inactive} of await get()){
      if(closesAt*1000>Date.now())(inactive?paused:cards).push({ticker,series,asset,minutes,opensAt,closesAt,yesAsk,noAsk})
    }
    if(!cards.length&&!paused.length)throw Object.assign(Error(),{status:503})
    return {provider:'polymarket',cards,paused}
  }
  if(query.view==='detail'&&typeof query.series==='string'&&typeof query.contract==='string'){
    const match=(await get()).find(m=>m.series===query.series&&m.ticker===query.contract&&m.closesAt*1000>Date.now())
    if(!match)throw Object.assign(Error(),{status:409})
    return {provider:'polymarket',...match,points:[]}
  }
  throw Object.assign(Error(),{status:400})
}
