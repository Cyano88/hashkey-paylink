import {transferHash} from './gateway-delivery.mjs'
import {randomBytes} from 'node:crypto'
import {PublicKey} from '@solana/web3.js'
import {isAddress,zeroAddress,padHex} from 'viem'
import {circleLinkKey,readCircleLink} from '../privy-circle-link.js'

type Domain=26|6|5
type Source={domain:Domain;depositor:string}
type Funding='gateway-bank'|'gateway-bill'|'gateway-checkout'|'gateway-esim'
const tokens={26:'0x3600000000000000000000000000000000000000',6:'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',5:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'}
const limit=BigInt(Number.MAX_SAFE_INTEGER)
function check(v:unknown):asserts v{if(!v)throw Error('Gateway cash verification failed')}
function units(v:unknown){
 check(typeof v==='string'&&/^\d{1,30}(?:\.\d{1,6})?$/.test(v))
 const [whole,fraction='']=v.split('.')
 return BigInt(whole+fraction.padEnd(6,'0'))
}
function word(s:string){
 if(/^0x(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(s))return padHex(s as `0x${string}`,{size:32}).toLowerCase()
 const key=new PublicKey(s)
 check(key.toBase58()===s)
 return '0x'+key.toBuffer().toString('hex')
}

export async function linkedSources(owner:string,read=readCircleLink){
 check(owner)
 const rows=await Promise.all((['base','arc','solana'] as const).map(async chain=>{
  const link=await read(circleLinkKey(owner,chain,'payment'))
  if(link===null)return null
  check(link&&link.privyUserId===owner&&link.chain===chain&&link.purpose==='payment'&&link.circleWalletId&&
    link.circleBlockchain===(chain==='solana'?'SOL':chain.toUpperCase()))
  const address=link.circleWalletAddress
  if(chain==='solana')check(new PublicKey(address).toBase58()===address&&PublicKey.isOnCurve(new PublicKey(address).toBytes())&&address!==PublicKey.default.toBase58())
  else check(isAddress(address)&&address!==zeroAddress)
  const domain:Domain=chain==='base'?6:chain==='arc'?26:5
  return {domain,depositor:chain==='solana'?address:address.toLowerCase(),id:link.circleWalletId}
 }))
 const sources:Source[]=rows.flatMap(r=>r?[{domain:r.domain,depositor:r.depositor}]:[])
 check(sources.length)
 return {sources,base:rows[0]}
}
async function post(request:typeof fetch,path:'balances'|'estimate?enableForwarder=true',body:unknown,signal:AbortSignal){
 const res=await request('https://gateway-api.circle.com/v1/'+path,{method:'POST',redirect:'error',cache:'no-store',
  headers:{'content-type':'application/json'},signal,body:JSON.stringify(body)})
 check(res.ok)
 return res.json()
}

async function holdings(sources:Source[],request:typeof fetch,signal:AbortSignal){
 check(sources.length&&new Set(sources.map(s=>s.domain)).size===sources.length)
 const data=await post(request,'balances',{token:'USDC',sources},signal)
 check(data.token==='USDC'&&Array.isArray(data.balances)&&data.balances.length===sources.length)
 let pending=false
 const rows=sources.map(source=>{
  const matches=data.balances.filter((row:{domain:number})=>row.domain===source.domain)
  check(matches.length===1)
  const row=matches[0]
  check((source.domain===5?row.depositor:row.depositor.toLowerCase())===source.depositor)
  if(row.pendingBatch!==undefined&&units(row.pendingBatch)>0n)pending=true
  return {...source,cash:units(row.balance)}
 })
 return {pending,rows,total:rows.reduce((s,r)=>s+r.cash,0n)}
}
export async function unifiedAccount(sources:Source[],request:typeof fetch=fetch){
 const {pending,total}=await holdings(sources,request,AbortSignal.timeout(4500))
 return pending?{state:'pending'}:{state:'ready',units:String(total)}
}

function spec(row:Source,base:string,value:bigint,to:Domain){
 return {version:1,sourceDomain:row.domain,destinationDomain:to,
  sourceContract:word(row.domain===5?'GATEwy4YxeiEbRJLwB6dXgg7q61e6zBPrMzYj5h1pRXQ':'0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'),
  destinationContract:word(to===5?'GATEm5SoBJiSw1v2Pz1iPBgUYkXzCUJ27XSXhDfSyzVZ':'0x2222222d7164433c4c09b0b0d809a9b52c04c205'),
  sourceToken:word(tokens[row.domain]),destinationToken:word(tokens[to]),sourceDepositor:word(row.depositor),
  sourceSigner:word(row.depositor),destinationRecipient:word(base),destinationCaller:word(zeroAddress),
  value:String(value),salt:'0x'+randomBytes(32).toString('hex'),hookData:'0x'}
}
async function price(group:Source[],values:bigint[],base:string|string[],request:typeof fetch,signal:AbortSignal,to:Domain){
 const intents=group.map((r,i)=>({spec:spec(r,Array.isArray(base)?base[i]:base,values[i],to),maxFee:'0',maxBlockHeight:'0'}))
 const data=await post(request,'estimate?enableForwarder=true',intents,signal)
 check(data.fees?.token==='USDC'&&Array.isArray(data.body)&&Array.isArray(data.fees.perIntent)&&
   data.body.length===group.length&&data.fees.perIntent.length===group.length)
 const fees=intents.map(({spec:s},i)=>{
  const b=data.body[i].burnIntent
  check(b&&Object.keys(b).sort().join(',')==='maxBlockHeight,maxFee,spec'&&Object.keys(b.spec).length===Object.keys(s).length&&
    data.fees.perIntent[i].domain===s.sourceDomain&&data.fees.perIntent[i].transferSpecHash===transferHash(s)&&typeof b.maxFee==='string'&&/^\d{1,30}$/.test(b.maxFee)&&
    typeof b.maxBlockHeight==='string'&&/^[1-9]\d{0,29}$/.test(b.maxBlockHeight))
  for(const [k,v] of Object.entries(s)){
   const echo=b.spec[k]
   if(typeof v==='string'&&v.startsWith('0x')&&k!=='salt'&&k!=='hookData')check(typeof echo==='string'&&word(echo)===v)
   else check(echo===v)
  }
  return BigInt(b.maxFee)
 })
 const cost=units(data.fees.total),maximum=fees.reduce((a,b)=>a+b,0n)
 check(cost<=maximum)
 return {fees,cost,maximum,intents:intents.map((intent,i)=>({...intent,maxFee:String(fees[i]),maxBlockHeight:String(data.body[i].burnIntent.maxBlockHeight)}))}
}

// Marketplace principal and fee must be priced as one batch. Circle charges
// the depositor directly, so no gas reimbursement transfer is added here.
export async function estimateCheckoutBatch(source:Source,legs:ReadonlyArray<{recipient:string;units:bigint}>,request:typeof fetch=fetch){
 check((source.domain===6||source.domain===26)&&isAddress(source.depositor)&&source.depositor!==zeroAddress)
 check(legs.length===2&&legs.every(l=>isAddress(l.recipient)&&l.recipient!==zeroAddress&&l.units>0n&&l.units<=limit))
 check(new Set([source.depositor,...legs.map(l=>l.recipient)].map(a=>a.toLowerCase())).size===3)
 const signal=AbortSignal.timeout(8500)
 const [quote,balance]=await Promise.all([
  price(legs.map(()=>source),legs.map(l=>l.units),legs.map(l=>l.recipient),request,signal,6),
  holdings([source],request,signal)
 ])
 const credit=legs.reduce((a,b)=>a+b.units,0n),maxDebit=credit+quote.maximum
 check(maxDebit<=limit)
 return {...quote,credit,maxDebit,available:balance.total,pending:balance.pending}
}

// Internal only. No signing material in the public review response.
export async function prepareUnified(input:{sources:Source[];total:string;funding:Funding},deps:{request?:typeof fetch}={}){
 return plan(input,deps)
}
// Unsigned preview only. The actual review and dispatch both reprice the selected credit.
// Reserve at most one thousandth of USDC inside a self-withdrawal budget.
const maxWithdrawalAllowance=1000n
export async function baseSendMax(source:Source,recipient:string,request:typeof fetch,to:Domain=6,withdrawMax=false){
 check((source.domain===6||source.domain===26)&&(to===5?/^0x[0-9a-f]{64}$/.test(recipient):isAddress(recipient)&&recipient!==zeroAddress))
 const signal=AbortSignal.timeout(8500)
 const snapshot=await holdings([source],request,signal)
 if(snapshot.pending)return {state:'pending'} as const
 const budget=snapshot.total<limit?snapshot.total:limit
 if(budget<1n)return {state:'insufficient'} as const
 let credit=budget
 for(let i=0;i<3;i++){
  const {maximum}=await price(snapshot.rows,[credit],recipient,request,signal,to)
  if(maximum>=budget)return {state:'insufficient'} as const
  if(withdrawMax){
   // The following signed review reprices this exact output and caps the
   // allowance at the available balance. Do not consume the last unit.
   const room=budget-maximum
   const reserve=room>maxWithdrawalAllowance?maxWithdrawalAllowance:(room-1n)/2n
   return {state:'maximum',credit:String(room-reserve),maxDebit:String(budget)} as const
  }
  if(credit+maximum<=budget)return {state:'maximum',credit:String(credit),maxDebit:String(credit+maximum)} as const
  credit=budget-maximum
 }
 return {state:'unavailable'} as const
}
export function prepareBaseSend(source:Source,recipient:string,total:string,request:typeof fetch,bankReview:boolean|'withdrawMax'=false,to:Domain=6,parallelExact=false){
 check((source.domain===6||source.domain===26)&&(to===5?/^0x[0-9a-f]{64}$/.test(recipient):isAddress(recipient)&&recipient!==zeroAddress))
 return plan({sources:[source],total,funding:'gateway-send'},{request},recipient,bankReview,to,parallelExact)
}
async function plan(input:{sources:Source[];total:string;funding:Funding|'gateway-send'},deps:{request?:typeof fetch},recipient?:string,bankReview:boolean|'withdrawMax'=false,to:Domain=6,parallelExact=false,splitOnly=false){
 const {sources,total,funding}=input,request=deps.request??fetch
 const base=sources.find(s=>s.domain===6)?.depositor
 check(((funding==='gateway-send'&&recipient&&sources.length===1&&isAddress(sources[0].depositor)&&sources[0].depositor!==zeroAddress)||(base&&isAddress(base)&&base!==zeroAddress))&&/^[1-9]\d{0,17}$/.test(total))
 const target=BigInt(total)
 if(target>limit)return {state:'cap'} as const
 const signal=AbortSignal.timeout(6500)
 // Bank orders and reviewed withdrawals are exact, single-source payments. Price does not depend on
 // holdings. Keep balance errors authoritative even if estimation also fails.
 const exact=parallelExact&&recipient&&sources.length===1
  ?price(sources,[target],recipient,request,signal,to).then(value=>({value}),error=>({error}))
  :null
 const snapshot=await holdings(sources,request,signal)
 if(snapshot.pending)return {state:'pending'} as const
 if(snapshot.total<target)return {state:'insufficient'} as const
 const active=snapshot.rows.filter(r=>r.cash>0n).sort((a,b)=>[26,6,5].indexOf(a.domain)-[26,6,5].indexOf(b.domain))
 const groups=Array.from({length:(1<<active.length)-1},(_,i)=>active.filter((_,j)=>(i+1)&(1<<j)))
  .filter(g=>(!splitOnly||g.length===2)&&g.reduce((sum,r)=>sum+r.cash,0n)>=target&&target>=BigInt(g.length))
  // Prefer EVM-only groups before adding a Solana leg, then fewer signatures.
  .sort((a,b)=>Number(a.some(r=>r.domain===5))-Number(b.some(r=>r.domain===5))||a.length-b.length)
 let shortfall:{estimatedFee:string;maxDebit:string}|undefined
 let calls=0,overCap=false
 for(const group of groups){
  // Leave the largest balance room for the forwarding fee.
  group.sort((a,b)=>a.cash>b.cash?-1:a.cash<b.cash?1:0)
  let reserves=group.map(()=>0n)
  for(let pass=0;pass<3;pass++){
   const capacities=group.map((r,i)=>r.cash-reserves[i])
   const capacity=capacities.reduce((a,b)=>a+b,0n)
   if(capacity<target||capacities.some(n=>n<=0n))break
   const count=BigInt(group.length)
   const values=capacities.map(n=>capacity===count?1n:1n+(target-count)*(n-1n)/(capacity-count))
   let left=target-values.reduce((a,b)=>a+b,0n)
   for(let i=0;i<values.length&&left;i++)if(values[i]<capacities[i]){values[i]++;left--}
   check(left===0n)
   if(++calls>6)return {state:'unavailable'} as const
   const estimate=exact?await exact:null
   if(estimate&&'error' in estimate)throw estimate.error
   const {fees,cost,maximum,intents}=estimate?estimate.value:await price(group,values,recipient??base!,request,signal,to)
   if(target+maximum>limit){overCap=true;break}
   if(values.every((v,i)=>v+fees[i]<=group[i].cash)){
    let reviewed=maximum
    if(bankReview){
     check(funding==='gateway-send'&&intents.length===1&&group.length===1)
     // Round only the displayed and signed ceiling. Never change the exact Paycrest deposit.
     const rounded=bankReview==='withdrawMax'?maximum+maxWithdrawalAllowance:(maximum+999n)/1000n*1000n
     const available=group[0].cash<limit?group[0].cash:limit
     if(target+maximum>available)return {state:'cap'} as const
     reviewed=target+rounded<=available?rounded:available-target
     intents[0].maxFee=String(reviewed)
     fees[0]=reviewed
    }
    return {state:'estimate',intents,funding,total,credit:total,estimatedFee:String(cost),maxDebit:String(target+reviewed),
     sources:group.map((r,i)=>({domain:r.domain,credit:String(values[i]),maxFee:String(fees[i])}))} as const
   }
   if(funding==='gateway-send')shortfall={estimatedFee:String(cost),maxDebit:String(target+maximum)}
   reserves=fees
  }
 }
 return {state:overCap?'cap':'insufficient',...(!overCap&&shortfall?{shortfall}:{})} as const
}


// Read-only. Always price delivery to the configured service treasury on Base.
// Keep both reviewed credits fixed when repricing a split. Never shift value
// between accounts after the user has signed.
export async function prepareServiceSplit(sources:Source[],total:string,recipient:string,request:typeof fetch,
 reviewed?:Array<{spec:{sourceDomain:Domain;value:string}}>){
 check(sources.length===2&&sources.some(s=>s.domain===6)&&sources.some(s=>s.domain===26))
 check(isAddress(recipient)&&recipient!==zeroAddress&&sources.every(s=>s.depositor!==recipient.toLowerCase()))
 check(/^[1-9]\d{0,17}$/.test(total)&&BigInt(total)<=limit)
 if(!reviewed)return plan({sources,total,funding:'gateway-send'},{request},recipient,false,6,false,true)
 check(reviewed.length===2&&new Set(reviewed.map(i=>i.spec.sourceDomain)).size===2)
 const group=reviewed.map(i=>sources.find(s=>s.domain===i.spec.sourceDomain)!)
 const values=reviewed.map(i=>BigInt(i.spec.value))
 check(group.every(Boolean)&&values.every(v=>v>0n)&&values[0]+values[1]===BigInt(total))
 const signal=AbortSignal.timeout(6500)
 const [snapshot,quote]=await Promise.all([holdings(group,request,signal),price(group,values,recipient,request,signal,6)])
 check(!snapshot.pending&&snapshot.rows.every((r,i)=>values[i]+quote.fees[i]<=r.cash))
 return {state:'estimate',intents:quote.intents}
}

export async function serviceEstimate(sources:Source[],funding:'gateway-bill'|'gateway-esim',total:string,recipient:string,request:typeof fetch=fetch){
 check(isAddress(recipient)&&recipient!==zeroAddress&&!sources.some(s=>s.domain!==5&&s.depositor.toLowerCase()===recipient.toLowerCase()))
 const result=await plan({sources,total,funding},{request},recipient)
 if(result.state!=='estimate')return result
 const {estimatedFee,maxDebit,credit}=result
 return {state:result.state,estimatedFee,maxDebit,credit}
}

export async function unifiedEstimate(...args:Parameters<typeof prepareUnified>){
 const result=await prepareUnified(...args)
 if(result.state!=='estimate')return result
 const {intents,...display}=result
 return display
}

export {holdings as gatewayHoldings}
export function solanaEarnSpec(depositor:string,wallet:string,gross:string,salt:string){
 check(isAddress(wallet)&&wallet!==zeroAddress&&/^[1-9]\d{0,14}$/.test(gross)&&/^0x[a-f0-9]{64}$/.test(salt))
 const key=new PublicKey(depositor)
 check(key.toBase58()===depositor&&PublicKey.isOnCurve(key.toBytes())&&!key.equals(PublicKey.default))
 return {...spec({domain:5,depositor},wallet,BigInt(gross),6),salt}
}
