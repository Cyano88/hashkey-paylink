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
const journal=multiJournal(queryDurablePostgres)
function check(v:unknown):asserts v{if(!v)throw Error('Review transfer again')}
const defaults={read:readCircleLink,profile:(id:string)=>localCurrencyProfileRepository.getByPocketId(id),request:fetch,
 journal,authorize:consumePocketPaymentApproval,
 wallet:async(token:string,id:string)=>(await import('../circle-solana-email.js')).readCircleUserWallet(token,'base',id)}
export async function cashSend(owner:string,b:Record<string,string>,d=defaults,client=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL,{retryCount:0,timeout:6000})})){
 check(typeof owner==='string'&&owner.length>0)
 const status=(r:{state:string}|null)=>({state:r?.state==='funded'?'sent':r?.state??'unknown'})
 if(b.action==='send-status'){
  check(/^cash-send:[a-f0-9-]{36}$/.test(b.payment))
  const checkedAt=Date.now()
  return {...status(await d.journal.lookup(owner,b.payment)),checkedAt}
 }
 async function account(user:string){
  const l=await d.read(circleLinkKey(user,'base','payment'))
  check(l&&l.privyUserId===user&&l.chain==='base'&&l.circleBlockchain==='BASE'&&l.purpose==='payment'&&l.circleWalletId&&isAddress(l.circleWalletAddress)&&l.circleWalletAddress!==zeroAddress)
  return l.circleWalletAddress.toLowerCase()
 }
 const maximum=b.action==='send-max'
 if(maximum||b.action==='send-balance'||b.action==='send-review'){
  const payment=await d.journal.activeSend(owner)
  if(payment)return {state:'checking',payment}
  if(b.action==='send-balance')return unifiedAccount([{domain:6,depositor:await account(owner)}],d.request)
 }
 const preview=b.action==='send-review'
 check(maximum||preview||b.action==='send-confirm')
 const payment=preview||maximum?'cash-send:'+randomUUID():b.payment
 const expiresAt=preview?Date.now()+60000:Number(b.expiresAt)
 const {recipient,pocketId}=b
 const credit=b.credit
 check(/^cash-send:[a-f0-9-]{36}$/.test(payment)&&typeof recipient==='string'&&isAddress(recipient)&&recipient!==zeroAddress&&
  (maximum||typeof credit==='string'&&/^[1-9]\d{0,15}$/.test(credit)&&BigInt(credit)<=BigInt(Number.MAX_SAFE_INTEGER))&&typeof pocketId==='string'&&(!pocketId||isPocketId(pocketId)))
 const destination=recipient.toLowerCase()
 check(!['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913','0x77777777dcc4d5a8b6e418fd04d8997ef11000ee','0x2222222d7164433c4c09b0b0d809a9b52c04c205'].includes(destination))
 const readPayment=async()=>{
  const payer=await account(owner)
  let target=''
  if(pocketId){
   const profile=await d.profile(pocketId)
   check(profile?.privyUserId&&profile.privyUserId!==owner)
   target=profile.privyUserId
   check(await account(target)===destination)
  }
  return {kind:'send',state:'review',owner,payment,payer,total:credit,recipient:destination,expiresAt,
   revision:JSON.stringify([target,pocketId,destination,credit])}
 }
 if(maximum){
  const payer=await account(owner)
  return baseSendMax({domain:6,depositor:payer},destination,d.request)
 }
 const secret=await cashReviewKey()
 const service=multiAuthorization({pilotOwner:owner,secret,sendOnly:true,readPayment,readLink:d.read,journal:d.journal,
  clients:{base:client},request:d.request,readWallet:(_:string,id:string)=>d.wallet(b.userToken,id),
  authorize:()=>d.authorize(b.approval,owner)})
 if(preview){
  try{
   const r=await service.prepare(owner,payment)
   check(r.legs.length===1&&r.legs[0].domain===6&&r.expiresAt===expiresAt)
   const {digest,data}=r.legs[0]
   return {state:'review',payment,recipient:destination,pocketId,credit,expiresAt,estimatedFee:r.estimatedFee,maxDebit:r.maxDebit,token:r.token,digest,data}
  }catch(e){
   if(e instanceof Error&&['cash-cap','cash-insufficient','cash-pending'].includes(e.message))return {state:e.message.slice(5)}
   throw e
  }
 }
 check(typeof b.userToken==='string'&&b.userToken&&typeof b.approval==='string'&&b.approval)
 return status(await service.confirm(owner,payment,b.token,[{domain:6,signature:b.signature}]))
}
