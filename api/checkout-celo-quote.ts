import {createHash,randomUUID} from 'node:crypto'
import {formatUnits,getAddress,isAddress,parseUnits,type Hex} from 'viem'
import {appendLoopsCeloTag} from './celo-attribution.js'
import {POCKET_CELO,TEXTILE_CELO_REACTOR} from '../src/pocket/lib/pocketCelo.js'
import {mutateDurableJson,readDurableJson} from './render-durable-store.js'
import {verifiedPrivyUser} from './privy-circle-link.js'
import {readBscWallet} from './pocket/bsc-wallet.js'
import type {Request} from 'express'

type Proof={nonce:string;issuedAt:number;signature:string}
type Input={orderId:string;amount:string;payer:string;expiresAt:string;proof?:Proof}
export async function checkoutCeloPayer(req:Request){
 const identity=await verifiedPrivyUser(req)
 const wallet=await readBscWallet(identity.userId)
 if(!wallet)throw Error('Open your Celo wallet in Pocket to continue.')
 return {owner:identity.userId,address:wallet.address,walletId:wallet.id}
}

export async function requestTextileQuote(input:Input,request=fetch,key=process.env.TEXTILE_API_KEY,now=Date.now){
 const {USDT,cNGN}=POCKET_CELO.assets
 const payer=getAddress(input.payer)
 const units=parseUnits(input.amount,cNGN.decimals).toString()
 if(!/^\d{1,12}(\.\d{1,2})?$/.test(input.amount)||BigInt(units)<=0n||Date.parse(input.expiresAt)<=now())throw Error('Checkout expired or amount invalid.')
 const p=input.proof
 if(!key&&p&&(!/^0x[0-9a-f]{64}$/i.test(p.nonce)||!/^0x[0-9a-f]{130}$/i.test(p.signature)||!Number.isSafeInteger(p.issuedAt)||Math.abs(now()-p.issuedAt)>60000))throw Error('Refresh your wallet approval.')
 const res=await request('https://api.textilecredit.com/v2/rfq/request',{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(75000),
  headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
  body:JSON.stringify({chainId:POCKET_CELO.chainId,taker:payer,sellToken:USDT.address,buyToken:cNGN.address,buyAmount:units,...(!key&&p?{takerProof:{nonce:p.nonce,issuedAt:p.issuedAt,signature:p.signature}}:{})})})
 if(!key&&res.status===401)throw Object.assign(Error('Confirm your Celo wallet to continue.'),{code:'wallet_proof_required'})
 if(!res.ok)throw Error('Payment price is temporarily unavailable.')
 const {data}=await res.json()
 if(data?.status==='no_quote')throw Error('No payment price is available for this amount right now.')
 const q=data?.quote
 const deadline=Math.min(Date.parse(q?.expiresAt),Date.parse(input.expiresAt))
 if(data?.status!=='quoted'||!/^rfq_[\w-]{1,96}$/.test(data.rfqId)||q?.taker?.toLowerCase()!==payer.toLowerCase()||q.buyAmount!==units||
    typeof q.takerPays!=='string'||!/^[1-9]\d{0,77}$/.test(q.takerPays)||!Number.isFinite(deadline)||deadline<=now()||
    !isAddress(q.reactor)||getAddress(q.reactor)!==getAddress(TEXTILE_CELO_REACTOR)||!key&&!/^rfqc_[\w-]{1,256}$/.test(data.claimToken))throw Error('Payment price could not be verified.')
 const swap=data.transactions?.swap
 if(swap?.chainId!==POCKET_CELO.chainId||swap.to?.toLowerCase()!==q.reactor.toLowerCase()||swap.value!=='0'||typeof swap.data!=='string'||!/^0x(?:[a-f\d]{2}){4,}$/i.test(swap.data))throw Error('Could not verify the conversion instructions.')
 return {review:{orderId:input.orderId,rfqId:data.rfqId as string,payer,merchantCngn:input.amount,debitUsdt:formatUnits(BigInt(q.takerPays),USDT.decimals),expiresAt:new Date(deadline).toISOString()},
  reactor:getAddress(q.reactor),swapData:appendLoopsCeloTag(swap.data as Hex),...(!key?{claimToken:data.claimToken as string}:{})}
}

type Stored={lease?:string;until:number;quote?:Awaited<ReturnType<typeof requestTextileQuote>>}
type Firm=Awaited<ReturnType<typeof requestTextileQuote>>
const recordKey=(id:string)=>'checkout:textile-rfq:'+id
export async function readReviewedQuote(id:string){
 if(!/^rfq_[\w-]{1,96}$/.test(id))return null
 return readDurableJson<Firm>(recordKey(id))
}
async function retainQuote(quote:Firm){
 await mutateDurableJson<Firm>(recordKey(quote.review.rfqId),old=>{
  if(old)throw Error('Payment quote reference is already in use.')
  return quote
 })
}
const defaultDeps={retainQuote,mutate:(key:string,fn:(old:Stored|undefined)=>Stored)=>mutateDurableJson<Stored>(key,fn),request:requestTextileQuote,now:Date.now}
export async function reviewCeloQuote(input:Input,d=defaultDeps){
 const key='checkout:textile-quote:'+createHash('sha256').update(input.orderId+':'+input.payer.toLowerCase()).digest('hex')
 const lease=randomUUID()
 const stored=await d.mutate(key,old=>{
  if(old&&old.until>d.now())return old
  return {lease,until:d.now()+90000}
 })
 if(stored.quote)return stored.quote.review
 if(stored.lease!==lease)throw Error('Your payment price is being prepared.')
 try{
  const quote=await d.request(input)
  await d.retainQuote(quote)
  await d.mutate(key,old=>{
   if(old?.lease!==lease)throw Error('Payment price expired.')
   return {quote,until:Date.parse(quote.review.expiresAt)}
  })
  return quote.review
 }catch(error){
  await d.mutate(key,old=>old?.lease===lease?{until:0}:old||{until:0})
  throw error
 }
}
