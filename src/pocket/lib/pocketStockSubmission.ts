import {keccak256,type Hex} from 'viem'
import {SponsoredTransferNotSubmitted} from './pocketSponsoredRequest'

export type StockTradeStage = 'idle' | 'preparing' | 'approving' | 'processing' | 'confirming' | 'completed' | 'failed'
export type StockPending = { signingSession?:string; signed?:{serialized:Hex;expiresAt:number;nextBroadcastAt:number}; relay?:'privy'; id?:string; gift?:{id:string;attemptId:string;operation:'approval'|'funding'|'claim'|'refund'}; xpayPaymentId?:string; details?:{recipient:string;amount:string;symbol:string;at:number}; key: string; hash: Hex; kind?: 'approval' | 'trade' | 'send' | 'gift'; status: 'pending' | 'confirmed' | 'failed' }
export const signingKey = (key: string) => 'pocket.xstocks.signing:' + key
const pendingKey = (key: string) => 'pocket.xstocks.pending:' + key
export const STOCK_ATTEMPTS_UPDATED='pocket:stock-attempts-updated'
const signingSession=crypto.randomUUID()
const historyKey=(key:string,id:string)=>'pocket.xstocks.attempt:'+encodeURIComponent(key)+':'+id
export function readStockAttempts(key:string):StockPending[]{
 const prefix='pocket.xstocks.attempt:'+encodeURIComponent(key)+':'
 const rows:StockPending[]=[]
 for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith(prefix)){const r=JSON.parse(localStorage.getItem(k)||'null');if(r?.key===key)rows.push(r)}}
 return rows
}
function saveStockAttempt(record:StockPending){if(!record.id)return;const k=historyKey(record.key,record.id);const old=JSON.parse(localStorage.getItem(k)||'null');if(old&&old.status!=='pending'&&record.status==='pending')return;localStorage.setItem(k,JSON.stringify(record));if(typeof window!=='undefined')window.dispatchEvent(new Event(STOCK_ATTEMPTS_UPDATED))}
const lastKey = (key: string) => 'pocket.xstocks.last:' + key

// This exact deployed chunk was inspected: it loads user authorization BEFORE the
// signed wallet RPC request. Do not broaden to arbitrary chunk or network errors.
export function isPrivyAuthorizationLoadError(reason: unknown): boolean {
 let current = reason
 for (let depth = 0; current && depth < 4; depth++) {
  const error = current as { message?: string; cause?: unknown }
  const message = typeof current === 'string' ? current : error.message || ''
  if (/Loading chunk 3374 failed/i.test(message) && /https:\/\/auth\.privy\.io\/_next\/static\/chunks\/3374\.c0ad4faf4fb4d221\.js(?:[?\s)]|$)/.test(message)) return true
  current = error.cause
 }
 return false
}
export function isPrivyChunkLoadError(reason: unknown): boolean {
 let current = reason
 for (let depth = 0; current && depth < 4; depth++) {
  const error = current as { message?: string; cause?: unknown }
  const message = typeof current === 'string' ? current : error.message || ''
  if (/Loading chunk [\w-]+ failed|ChunkLoadError/i.test(message) && /https:\/\/auth\.privy\.io\/_next\/static\/chunks\/[\w./-]+\.js(?:[?\s)]|$)/.test(message)) return true
  current = error.cause
 }
 return false
}
export function stockSubmissionError(reason: unknown): Error & { reconnectWallet?: boolean } {
 // Presentation is independent of submission certainty: new provider chunk names
 // must never clear a signing lock or authorize another payment.
 if (isPrivyChunkLoadError(reason)) return Object.assign(new Error('Your wallet connection could not load. Reload Pocket to restore it. Any pending payment will still be checked.'), reason instanceof Error ? reason : {}, { reconnectWallet: true })
 return reason instanceof Error ? reason : new Error('The transaction could not complete. Check Activity before retrying.')
}
export function readStockPending(key: string): StockPending | null {
 const value = localStorage.getItem(pendingKey(key))
 if (!value) return null
 if (/^0x[0-9a-f]{64}$/i.test(value)) return { key, hash: value as Hex, status: 'pending' }
 try {
  const saved = JSON.parse(value)
  if (/^0x[0-9a-f]{64}$/i.test(saved.hash) && ['approval', 'trade', 'send', 'gift'].includes(saved.kind)) return { ...saved, key, hash: saved.hash, kind: saved.kind, status: 'pending' }
 } catch { /* An unknown record never authorizes a retry. */ }
 return null
}
export function readStockLast(key: string): StockPending | null {
 try {
  const saved=JSON.parse(localStorage.getItem(lastKey(key)) || 'null')
  if(saved?.key===key && /^0x[0-9a-f]{64}$/i.test(saved.hash) && ['confirmed','failed'].includes(saved.status)) return saved
 } catch { /* Ignore invalid history. */ }
 return null
}
export function hasStockSubmission(key: string) { return !!localStorage.getItem(signingKey(key)) || !!localStorage.getItem(pendingKey(key)) }
export function settleStockPending(pending: StockPending, success: boolean): StockPending {
 const settled: StockPending = { ...pending, signed:undefined, status: success ? 'confirmed' : 'failed' }
 saveStockAttempt(settled)
 if(pending.id&&localStorage.getItem(signingKey(pending.key))===pending.id)localStorage.removeItem(signingKey(pending.key))
 const current = readStockPending(pending.key)
 if (current?.hash === pending.hash) {
  localStorage.setItem(lastKey(pending.key), JSON.stringify(settled))
  localStorage.removeItem(pendingKey(pending.key))
 }
 return settled
}
export async function runStockSubmission(options: {
 sponsored?:boolean;
 attemptId?:string;
 key: string; kind: NonNullable<StockPending['kind']>; xpayPaymentId?:string;
 gift?:StockPending['gift']; details?:StockPending['details'];
 prepare?:()=>Promise<{serialized:Hex;expiresAt:number}>;
 send: (attemptId:string,serialized?:Hex) => Promise<{ hash: Hex }>;
 wait?: (hash: Hex) => Promise<{ status: string }>;
 onPending: (pending: StockPending) => void;
 onUncertain: (uncertain: boolean) => void;
 onSubmitted?: () => void;
}) {
 const { key, kind, send, wait, onPending, onUncertain, onSubmitted, details, xpayPaymentId, gift } = options
 const existing=details?readStockAttempts(key).find(r=>r.status==='pending'&&r.details?.recipient.toLowerCase()===details.recipient.toLowerCase()&&r.details?.amount===details.amount&&r.details?.symbol===details.symbol):undefined
 if(existing){
  onPending(existing)
  try {
   if(!existing.hash)throw Error('This transfer is awaiting wallet confirmation. Check Activity.')
   if(wait){const receipt=await wait(existing.hash);onPending(settleStockPending(existing,receipt.status==='success'));if(receipt.status!=='success')throw Error('The transaction reverted.')}
   return existing.hash
  } catch(reason){const error=stockSubmissionError(reason);if(readStockAttempts(key).some(r=>r.id===existing.id&&r.status==='pending'))Object.assign(error,{transactionPending:true,attemptId:existing.id});throw error}
 }
 // Shared across hook instances: never start another signature while the
 // previous submission has no known transaction hash. Known-hash attempts
 // remain independently trackable and do not take this signing lock.
 if(localStorage.getItem(signingKey(key))||readStockAttempts(key).some(r=>r.status==='pending'&&!r.hash))throw Object.assign(new Error('A payment is still being checked. View Activity before trying again.'),{transactionPending:true})
 const id=options.attemptId||crypto.randomUUID()
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)||readStockAttempts(key).some(r=>r.id===id))throw new SponsoredTransferNotSubmitted('Review the transfer again before sending.')
 const draft:StockPending={key,kind,id,details,xpayPaymentId,gift,...(options.sponsored?{relay:'privy' as const}:{}),hash:'' as Hex,status:'pending'}
 if(options.prepare)draft.signingSession=signingSession
 localStorage.setItem(signingKey(key), id)
 try{saveStockAttempt(draft)}catch(reason){localStorage.removeItem(signingKey(key));throw reason}
 // Signing in progress is not an uncertain outcome. Only a rejected call with
 // an unknown broadcast outcome sets that warning.
 onUncertain(false)
 let hash: Hex | undefined
 try {
  onPending(draft)
  let prepared:StockPending|undefined
  if(options.prepare){
   const signed=await options.prepare()
   if(!/^0x(?:[0-9a-f]{2}){65,100000}$/i.test(signed.serialized)||!Number.isFinite(signed.expiresAt)||signed.expiresAt<=Date.now())throw new SponsoredTransferNotSubmitted('Review the updated amount to continue.')
   if(readStockAttempts(key).find(r=>r.id===id)?.status!=='pending')throw new SponsoredTransferNotSubmitted('Review the trade again.')
   const plannedHash=keccak256(signed.serialized)
   prepared={...draft,hash:plannedHash,signed:{...signed,nextBroadcastAt:Date.now()+60000}}
   // Persist signed bytes and their deterministic hash BEFORE any broadcast.
   saveStockAttempt(prepared)
   hash=plannedHash
   localStorage.setItem(pendingKey(key),JSON.stringify(prepared))
   onPending(prepared)
  }
  const result = await send(id,prepared?.signed?.serialized)
  if (!/^0x[0-9a-f]{64}$/i.test(result.hash)) throw Error('The wallet returned an invalid transaction reference.')
  if(hash&&result.hash.toLowerCase()!==hash.toLowerCase())throw Error('Transaction confirmation is being checked.')
  hash = result.hash
  const pending: StockPending = { ...(prepared||draft), hash, status: 'pending' }
  saveStockAttempt(pending)
  localStorage.setItem(pendingKey(key), JSON.stringify(pending))
  localStorage.removeItem(signingKey(key))
  onPending(pending); onSubmitted?.()
  if (wait) {
   const receipt = await wait(hash)
   onPending(settleStockPending(pending, receipt.status === 'success'))
   if (receipt.status !== 'success') throw Error('The transaction reverted. Your trade did not complete.')
  }
  return hash
 } catch (reason) {
  if (!hash) {
   const definitelyNotSent = !!options.prepare || reason instanceof SponsoredTransferNotSubmitted || (reason as { code?: number })?.code === 4001 || isPrivyAuthorizationLoadError(reason)
   if (definitelyNotSent) {localStorage.removeItem(signingKey(key));saveStockAttempt({...draft,status:'failed'});onPending({...draft,status:'failed'})}
   onUncertain(!definitelyNotSent)
  }
  const error = stockSubmissionError(reason)
  if(!hash&&localStorage.getItem(signingKey(key)))Object.assign(error,{transactionPending:true,attemptId:id})
  if (hash && readStockAttempts(key).some(r=>r.hash===hash&&r.status==='pending')) Object.assign(error, {transactionPending:true})
  throw error
 }
}

// Sign-only drafts from a prior app session cannot have reached broadcast.
// Legacy send-and-sign drafts have no session marker and remain unknown.
export function recoverStockSigningDrafts(key:string){
 for(const record of readStockAttempts(key)){
  if(record.status!=='pending'||!record.signingSession)continue
  if(!record.hash&&record.signingSession!==signingSession){saveStockAttempt({...record,status:'failed'});if(localStorage.getItem(signingKey(key))===record.id)localStorage.removeItem(signingKey(key))}
 }
}
export function acknowledgeStockBroadcast(record:StockPending,hash:Hex){
 if(hash.toLowerCase()===record.hash.toLowerCase()&&record.id&&localStorage.getItem(signingKey(record.key))===record.id)localStorage.removeItem(signingKey(record.key))
}
export function takeStockSignedRebroadcast(record:StockPending,now=Date.now()):Hex|undefined{
 const current=readStockAttempts(record.key).find(r=>r.id===record.id)
 if(!current||current.status!=='pending'||current.hash!==record.hash||!current.signed||current.signed.expiresAt<=now||current.signed.nextBroadcastAt>now)return
 if(keccak256(current.signed.serialized)!==current.hash)return
 saveStockAttempt({...current,signed:{...current.signed,nextBroadcastAt:now+60000}})
 return current.signed.serialized
}

// Only authenticated relay status may attach a missing hash or mark not submitted.
export function reconcileSponsoredStockAttempt(record:StockPending,result:{hash?:Hex;notSubmitted?:boolean}){
 if(record.relay!=='privy'||!record.id||record.hash||record.status!=='pending')return
 const current=readStockAttempts(record.key).find(r=>r.id===record.id)
 if(!current||current.hash||current.status!=='pending')return
 if(!result.notSubmitted&&(!result.hash||!/^0x[0-9a-f]{64}$/i.test(result.hash)))return
 const next:StockPending={...current,hash:result.hash||'' as Hex,status:result.notSubmitted?'failed':'pending'}
 saveStockAttempt(next)
 if(next.hash)localStorage.setItem(pendingKey(record.key),JSON.stringify(next))
 if(!readStockAttempts(record.key).some(r=>r.id!==record.id&&r.status==='pending'&&!r.hash))localStorage.removeItem(signingKey(record.key))
 return next
}

// Server-verified XPay source proof can clear only that payment's trade attempt.
export function settleXPaySourceProof(key:string,paymentId:string,hash:Hex){
 const matches=readStockAttempts(key).filter(r=>r.xpayPaymentId===paymentId&&r.kind==='trade'&&r.status==='pending'&&(!r.hash||r.hash.toLowerCase()===hash.toLowerCase()))
 if(matches.length!==1)return
 const r=matches[0]
 settleStockPending({...r,hash},true)
 if(!r.hash&&!readStockAttempts(key).some(other=>other.id!==r.id&&other.status==='pending'&&!other.hash))localStorage.removeItem(signingKey(key))
}

// Call only with a canonical gift receipt returned by the authenticated gift service.
export function settleStockGiftProof(key:string,giftId:string,operation:'funding'|'claim'|'refund',hash:Hex){
 if(!/^0x[0-9a-f]{64}$/i.test(hash))return
 const matches=readStockAttempts(key).filter(r=>r.gift?.id===giftId&&r.gift.operation===operation&&r.status==='pending'&&(!r.hash||r.hash.toLowerCase()===hash.toLowerCase()))
 if(matches.length!==1)return
 const record=matches[0];settleStockPending({...record,hash},true)
 if(!record.hash&&!readStockAttempts(key).some(r=>r.id!==record.id&&r.status==='pending'&&!r.hash))localStorage.removeItem(signingKey(key))
}
