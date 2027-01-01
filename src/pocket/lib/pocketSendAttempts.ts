const executing=new Set<string>()
export function claimSendAttempt(owner:string,id:string){const k=owner+':'+id;if(executing.has(k))return false;executing.add(k);return true}
export function releaseSendAttempt(owner:string,id:string){executing.delete(owner+':'+id)}
import type { PocketNetwork, PocketActivityRow } from './pocketSchemas'
export type PocketSendAttempt = {
 asset?: 'USDC' | 'USDT'; idempotencyKey: string; owner: string; network: PocketNetwork; sourceAddress: string; recipient: string; amount: string;
 fingerprint: string; context: string; state: 'preparing'|'submitted'|'accepted'|'confirmed'|'failed';
 challengeId: string; transactionId: string; txHash: string; createdAt: number; updatedAt: number; error?: string
}
const PREFIX = 'pocket:send-attempt:v1:'
export const POCKET_SENDS_UPDATED = 'pocket:sends-updated'
export const sendOwner = (owner: string) => owner.trim().toLowerCase()
const key = (owner:string,id:string) => PREFIX + encodeURIComponent(sendOwner(owner)) + ':' + encodeURIComponent(id)
// In the quoted direct-send flow the relay signature is saved before broadcast.
// Only repair identifiable preparation failures. A timeout alone proves nothing.
function stoppedBeforeRelay(record:PocketSendAttempt, storage:Storage) {
 if(record.context!=='send'||record.network!=='solana'||record.state!=='preparing'||
    record.challengeId||record.transactionId||record.txHash||!record.error)return false
 if(!/^(Network fees changed|Review the refreshed fees|Solana payment could not be prepared|The approved Solana transaction does not match|The prepared transfer does not match|Circle did not return a sign|Approve this payment with fingerprint|Reconnect your Pocket wallet before paying|Insufficient USD[CT] to cover the amount and fees|A previous Solana payment needs confirmation|Accepted fee quote required|Solana relay not configured)/i.test(record.error))return false
 return !storage.getItem('pocket:solana-relay:pending:'+record.sourceAddress)
}

export function sendFailureHint(error:string) {
 if(error==='Transfer cancelled before approval.')return error
 if(/failed on-chain|reverted/i.test(error))return 'The network rejected the transfer. Check Activity before retrying.'
 if(/155509|paymaster policy/i.test(error))return 'Network sponsorship is unavailable. Contact support before retrying.'
 if(/previous Solana payment/i.test(error))return 'Check your previous Solana transfer in Activity before sending again.'
 if(/insufficient USD[CT] to cover/i.test(error))return 'Insufficient balance for the amount and fees. Try a smaller amount.'
 if(/fees changed|fee quote|refreshed fees|payment quote|quote expired/i.test(error))return 'Fees changed. Review the updated total and approve again.'
 if(/different signed-in account|reconnect|sign in again/i.test(error))return 'Reconnect the original wallet before trying again.'
 if(/approval|signing challenge|signed Solana transaction|approve this payment|cancelled|rejected/i.test(error))return 'Approval did not complete. Review the transfer and approve again.'
 if(/expired without confirmation/i.test(error))return 'The transaction expired without confirmation. Review the transfer again.'
 return 'Transfer failed. Check your balance and review the transfer before retrying.'
}

export function readSendAttempts(owner:string, storage:Storage=localStorage):PocketSendAttempt[] {
 if(!owner)return []
 const prefix=PREFIX+encodeURIComponent(sendOwner(owner))+':'
 const records:PocketSendAttempt[]=[]
 for(let i=0;i<storage.length;i++) {const k=storage.key(i);if(!k?.startsWith(prefix))continue
  const record=JSON.parse(storage.getItem(k)||'null') as PocketSendAttempt|null
  if(!record||record.owner!==sendOwner(owner)||!record.idempotencyKey||!record.sourceAddress||!record.recipient||!record.amount||!['solana','base','arbitrum','arc','ethereum','polygon'].includes(record.network)||!['preparing','submitted','accepted','confirmed','failed'].includes(record.state)||!Number.isFinite(record.createdAt))throw Error('A saved transfer could not be read. Check Activity before repeating it.')
  if (!['USDC','USDT'].includes(record.asset ?? 'USDC') || (record.asset === 'USDT' && record.network === 'arc')) throw Error('A saved transfer has an invalid asset. Check Activity before repeating it.')
  if(stoppedBeforeRelay(record,storage)){
   record.state='failed';record.updatedAt=Date.now();storage.setItem(k,JSON.stringify(record))
  }
  // Repair only the explicit pre-challenge policy rejection, not lost responses.
  if(record.state==='preparing'&&!record.challengeId&&!record.transactionId&&!record.txHash
    &&/code 155509/.test(record.error||'')&&/needs to setup paymaster policy/i.test(record.error||'')){
   record.state='failed';record.updatedAt=Date.now();storage.setItem(k,JSON.stringify(record))
  }
  records.push(record)
 }
 return records.sort((a,b)=>b.createdAt-a.createdAt)
}
export function saveSendAttempt(record:PocketSendAttempt, storage:Storage=localStorage) {
 const k=key(record.owner,record.idempotencyKey),old=JSON.parse(storage.getItem(k)||'null') as PocketSendAttempt|null
 // Late callbacks cannot overwrite another attempt or regress a terminal result.
 const next=old&&['confirmed','failed'].includes(old.state)?old:{...record,owner:sendOwner(record.owner),updatedAt:Date.now()}
 storage.setItem(k,JSON.stringify(next))
 if(typeof window!=='undefined')window.dispatchEvent(new Event(POCKET_SENDS_UPDATED))
 return next
}
export function updateSendAttempt(owner:string,id:string,patch:Partial<PocketSendAttempt>,storage:Storage=localStorage) {
 const record=readSendAttempts(owner,storage).find(r=>r.idempotencyKey===id)
 return record?saveSendAttempt({...record,...patch,owner:record.owner,idempotencyKey:record.idempotencyKey},storage):null
}
export function migrateLegacySends(owner:string,wallets:Partial<Record<PocketNetwork,{address:string}>>,storage:Storage=localStorage) {
 for(const [legacy,rail]of [['pocket:evm-send:operation:v1','evm'],['pocket:solana-send:operation:v2','solana']]as const){
  const value=JSON.parse(storage.getItem(legacy)||'null');if(!value)continue
  const network:PocketNetwork=rail==='solana'?'solana':value.network
  const source=value.sourceAddress||(rail==='solana'?value.fingerprint?.split(':')[0]:'')
  const linked=wallets[network]?.address
  if(!linked||!source||(network==='solana'?linked!==source:linked.toLowerCase()!==source.toLowerCase()))continue
  if(!value.idempotencyKey||!value.recipient||!value.amount)continue
  saveSendAttempt({...value,owner:sendOwner(owner),network,sourceAddress:source,context:value.context||'send',txHash:value.txHash||'',createdAt:value.createdAt||value.updatedAt},storage)
  storage.removeItem(legacy)
 }
}
export function mergeSendActivity(rows:PocketActivityRow[],attempts:PocketSendAttempt[]):PocketActivityRow[] {
 const matchKey=(network:string,hash:string)=>network+':'+(network==='solana'?hash:hash.toLowerCase())
 const terminal=new Map(attempts.filter(r=>r.txHash&&['confirmed','failed'].includes(r.state)).map(r=>[matchKey(r.network,r.txHash),r]))
 rows=rows.map(row=>{
  const saved=row.txHash?terminal.get(matchKey(row.chain||'',row.txHash)):undefined
  // Local chain proof may advance an ordinary transfer, never bank/bill/request settlement.
  if(saved&&['wallet-withdrawal','wallet-transfer'].includes(row.source||'')&&['pending','submitted','processing',''].includes(row.paycrestStatus||''))return {...row,paycrestStatus:saved.state==='confirmed'?'confirmed':'failed'}
  return row
 })
 const hashes=new Set(rows.filter(r=>r.txHash).map(r=>matchKey(r.chain||'',r.txHash)))
 const local=attempts.filter(r=>!r.txHash||!hashes.has(matchKey(r.network,r.txHash))).map<PocketActivityRow>(r=>({eventId:'send:'+r.idempotencyKey,txHash:r.txHash,chain:r.network,payer:r.sourceAddress,recipient:r.recipient,amount:r.amount,assetSymbol:r.asset??'USDC',memo:r.context.startsWith('request:')?'Request payment':`${r.asset??'USDC'} sent`,ts:r.createdAt,source:r.context.startsWith('request:')?'request':'wallet-withdrawal',settlementType:'wallet_transfer',direction:'out',paycrestStatus:r.state==='confirmed'?'confirmed':r.state==='failed'?'failed':'pending',supportReference:r.idempotencyKey,...(r.context==='send'&&r.state==='failed'?{failureReason:sendFailureHint(r.error||'')}:{})}))
 return [...rows,...local].sort((a,b)=>b.ts-a.ts)
}
