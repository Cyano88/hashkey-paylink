import {recipientAccount,solanaDelivery} from './gateway-solana-delivery.mjs'
import {randomUUID,randomBytes} from 'node:crypto'
import {createPublicClient,http,isAddress,zeroAddress} from 'viem'
import {readCircleLink,circleLinkKey} from '../privy-circle-link.js'
import {localCurrencyProfileRepository} from '../local-currency-profile.js'
import {isPocketId} from '../../src/pocket/lib/pocketId.js'
import {queryDurablePostgres} from '../render-durable-store.js'
import {consumePocketPaymentApproval} from './payment-security.js'
import {multiAuthorization} from './gateway-multi.mjs'
import {multiJournal} from './gateway-multi-journal.mjs'
import {baseSendMax,unifiedAccount} from './gateway-unified.js'

let storedKey:Promise<Buffer>|undefined
async function createKey(){
 await queryDurablePostgres('CREATE TABLE IF NOT EXISTS pocket_cash_review_key (id smallint PRIMARY KEY CHECK(id=1), material bytea NOT NULL CHECK(octet_length(material)=32))')
 await queryDurablePostgres('INSERT INTO pocket_cash_review_key VALUES(1,$1) ON CONFLICT DO NOTHING',[randomBytes(32)])
 const {rows}=await queryDurablePostgres('SELECT material FROM pocket_cash_review_key WHERE id=1')
 check(Buffer.isBuffer(rows[0]?.material)&&rows[0].material.length===32)
 return rows[0].material as Buffer
}
export async function cashReviewKey(){
 const key=process.env.POCKET_GATEWAY_SEND_SECRET
 if(key){check(Buffer.byteLength(key)>=32);return Buffer.from(key)}
 return storedKey??=createKey().catch(e=>{storedKey=undefined;throw e})
}
const defaultArcClient=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL_ARC_MAINNET||'https://rpc.mainnet.arc.io',{retryCount:0,timeout:6000})})
import {notifyCashOwner} from './gateway-cash-dispatch.js'
const journal=multiJournal(queryDurablePostgres,notifyCashOwner)
function check(v:unknown):asserts v{if(!v)throw Error('Review transfer again')}
const defaults={read:readCircleLink,profile:(id:string)=>localCurrencyProfileRepository.getByPocketId(id),request:fetch,
 journal,authorize:consumePocketPaymentApproval,
 wallet:async(token:string,id:string,chain:'base'|'arc')=>(await import('../circle-solana-email.js')).readCircleUserWallet(token,chain,id)}
export async function cashSend(owner:string,b:Record<string,string>,d=defaults,client=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL,{retryCount:0,timeout:6000})}),arcClient=defaultArcClient,solana=solanaDelivery){
 check(typeof owner==='string'&&owner.length>0)
 const status=(r:{state:string}|null)=>({state:r?.state==='funded'?'sent':r?.state??'unknown'})
 if(b.action==='send-status'){
  check(/^cash-send:[a-f0-9-]{36}$/.test(b.payment))
  const checkedAt=Date.now()
  let row=await d.journal.lookup(owner,b.payment)
  if(row?.fast){
   const result=await d.journal.drain(client,arcClient,solana,{owner,payment:b.payment})
   if(result.funded)row=await d.journal.lookup(owner,b.payment)
   else if(result.retryMs)row={...row,retryMs:result.retryMs}
  }
  return {...status(row),checkedAt,
   ...(row?.retryMs?{retryMs:row.retryMs}:{}),
   ...(row?.dispatchedAt?{dispatchedAt:row.dispatchedAt}:{}),
   ...(row?.receipt?{receipt:row.receipt}:{}),
   ...(row?.state==='funded'&&row.transactions?.[0]?{txHash:row.transactions[0]}:{})}
 }
 const to=b.destinationChain??'base'
 check(to==='base'||to==='arc'||to==='solana'&&solana)
 const destinationDomain=to==='solana'?5:to==='arc'?26:6
 const from=b.sourceChain??'base'
 check(from==='base'||from==='arc')
 const domain=from==='arc'?26:6
 async function account(user:string,chain:'arc'|'base'|'solana'='base',read=d.read){
  const l=await read(circleLinkKey(user,chain,'payment'))
  if(chain==='solana'){
   check(l&&l.privyUserId===user&&l.chain===chain&&l.circleBlockchain==='SOL'&&l.purpose==='payment'&&l.circleWalletId)
   return l.circleWalletAddress
  }
  check(l&&l.privyUserId===user&&l.chain===chain&&l.circleBlockchain===chain.toUpperCase()&&l.purpose==='payment'&&l.circleWalletId&&isAddress(l.circleWalletAddress)&&l.circleWalletAddress!==zeroAddress)
  return l.circleWalletAddress.toLowerCase()
 }
 const maximum=b.action==='send-max'
 if(maximum||b.action==='send-balance'||b.action==='send-review'){
  const payment=await d.journal.activeSend(owner)
  if(payment)return {state:'checking',payment}
  if(b.action==='send-balance'){
   const depositor=await account(owner,from)
   const [balance,arc]=await Promise.all([
    unifiedAccount([{domain,depositor}],d.request),
    from==='base'?d.read(circleLinkKey(owner,'arc','payment')).catch(()=>null):null
   ])
   const arcAvailable=!!arc&&arc.privyUserId===owner&&arc.chain==='arc'&&arc.purpose==='payment'&&arc.circleBlockchain==='ARC'&&!!arc.circleWalletId&&isAddress(arc.circleWalletAddress)&&arc.circleWalletAddress!==zeroAddress
   return {...balance,sourceChain:from,arcAvailable}
  }
 }
 const preview=b.action==='send-review'
 check(maximum||preview||b.action==='send-confirm')
 const payment=preview||maximum?'cash-send:'+randomUUID():b.payment
 const expiresAt=preview?Date.now()+60000:Number(b.expiresAt)
 const {recipient,pocketId}=b
 const credit=b.credit
 check(/^cash-send:[a-f0-9-]{36}$/.test(payment)&&typeof recipient==='string'&&(to==='solana'?/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(recipient):isAddress(recipient)&&recipient!==zeroAddress)&&
  (maximum||typeof credit==='string'&&/^[1-9]\d{0,15}$/.test(credit)&&BigInt(credit)<=BigInt(Number.MAX_SAFE_INTEGER))&&typeof pocketId==='string'&&(!pocketId||isPocketId(pocketId)))
 const receiver=to==='solana'?recipient:recipient.toLowerCase()
 const destination=to==='solana'?await recipientAccount(receiver,solana):receiver
 if(!destination)return {state:'missing-account',sourceChain:from}
 check(!['0x3600000000000000000000000000000000000000','0x833589fcd6edb6e08f4c7c32d4f71b54bda02913','0x77777777dcc4d5a8b6e418fd04d8997ef11000ee','0x2222222d7164433c4c09b0b0d809a9b52c04c205'].includes(destination))
 const withdrawMax=(maximum||preview)&&b.withdrawMax==='1'
 if(withdrawMax)check(!pocketId&&await account(owner,to)===receiver)
 const readPayment=async(_owner?:string,_payment?:string,read=d.read)=>{
  const payer=await account(owner,'base',read)
  let target=''
  if(pocketId){
   const profile=await d.profile(pocketId)
   check(profile?.privyUserId&&profile.privyUserId!==owner)
   target=profile.privyUserId
   check(await account(target,to)===receiver)
  }
  // Only a server-verified self transfer may use the early wallet-credit path.
  const ownWallet=!preview&&!pocketId&&(to==='base'?payer:await account(owner,to,read).catch(()=>null))===receiver
  return {kind:'send',ownWallet,withdrawMax,receiver,destinationDomain,state:'review',owner,payment,payer,total:credit,recipient:destination,expiresAt,
   revision:JSON.stringify([target,pocketId,destination,credit,...(to!=='base'?[to,receiver]:[])])}
 }
 if(maximum){
  const payer=await account(owner,from)
  const maximum=await baseSendMax({domain,depositor:payer},destination,d.request,destinationDomain,withdrawMax)
  return from==='arc'?{...maximum,sourceChain:from}:maximum
 }
 const secret=await cashReviewKey()
 const service=multiAuthorization({pilotOwner:owner,secret,sendOnly:true,sourceDomain:domain,readPayment,readLink:d.read,journal:d.journal,
  clients:{base:client,arc:arcClient},request:d.request,readWallet:(_:string,id:string)=>d.wallet(b.userToken,id,from),
  authorize:()=>d.authorize(b.approval,owner)})
 if(preview){
  try{
   const r=await service.prepare(owner,payment)
   check(r.legs.length===1&&r.legs[0].domain===domain&&r.expiresAt===expiresAt)
   const {digest,data}=r.legs[0]
   return {state:'review',destinationChain:to,sourceChain:from,payment,recipient:receiver,pocketId,credit,expiresAt,estimatedFee:r.estimatedFee,maxDebit:r.maxDebit,token:r.token,digest,data}
  }catch(e){
   if(e instanceof Error&&['cash-cap','cash-insufficient','cash-pending'].includes(e.message))return {state:e.message.slice(5)}
   throw e
  }
 }
 check(typeof b.userToken==='string'&&b.userToken&&typeof b.approval==='string'&&b.approval)
 return status(await service.confirm(owner,payment,b.token,[{domain,signature:b.signature}]))
}
