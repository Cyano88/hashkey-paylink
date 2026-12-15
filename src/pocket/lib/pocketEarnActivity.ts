import { createPublicClient, http, isAddress, type Address, type Hex } from 'viem'
import { xLayer } from 'viem/chains'
import type { PocketActivityRow } from '../models/pocketActivity'
import { preparePocketEarnCall, POCKET_EARN_POOL } from './pocketEarnCalls'
import { sponsoredEarnProof } from './pocketEarnProof'

export const POCKET_EARN_UPDATED = 'pocket:earn-updated'
export type EarnRecord = { id:string; owner:Address; action:'deposit'|'withdraw'; symbol:'USDC'|'USDT0'; amount:string; createdAt:number; status:'processing'|'confirmed'|'failed'|'needs_review'|'approval_ready'; hash?:Hex; approvalHash?:Hex; stage?:'approval'|'execution'; approvalAttemptId?:string; executionAttemptId?:string }
export type EarnAttemptResolver = (owner:Address, attemptId:string) => Promise<{hash?:Hex|null;notSubmitted?:boolean}>
const attemptValid=(id?:string)=>id===undefined||/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
const key=(scope:string)=>'pocket.earn.v1:'+scope.trim().toLowerCase()
function valid(record:EarnRecord):boolean {
  try {
    if(!record||!/^earn_[0-9a-f-]{36}$/i.test(record.id)||!isAddress(record.owner)||!['deposit','withdraw'].includes(record.action)||!['USDC','USDT0'].includes(record.symbol)||!Number.isFinite(record.createdAt)||record.createdAt<=0||!['processing','confirmed','failed','needs_review','approval_ready'].includes(record.status))return false
    if(!attemptValid(record.approvalAttemptId)||!attemptValid(record.executionAttemptId)||(record.approvalAttemptId&&record.approvalAttemptId===record.executionAttemptId))return false
    if(record.status==='approval_ready'&&(record.action!=='deposit'||!record.approvalHash||record.hash||record.executionAttemptId||record.stage!=='approval'))return false
    preparePocketEarnCall(record)
    return (!record.hash||/^0x[0-9a-f]{64}$/i.test(record.hash))&&(!record.approvalHash||/^0x[0-9a-f]{64}$/i.test(record.approvalHash))&&(!record.stage||['approval','execution'].includes(record.stage))&&(record.status!=='confirmed'||!!record.hash)
  }catch{return false}
}
export function readEarnRecords(scope:string, storage:Pick<Storage,'getItem'>=localStorage):EarnRecord[] {
  if(!scope)return []
  const raw=storage.getItem(key(scope));if(!raw)return []
  const rows:unknown=JSON.parse(raw)
  if(!Array.isArray(rows))throw Error('Invalid Earn activity')
  return rows.filter(valid)
}
export function saveEarnRecord(scope:string,record:EarnRecord,storage:Pick<Storage,'getItem'|'setItem'>=localStorage) {
  if(!scope||!valid(record))throw Error('Invalid Earn activity')
  const rows=readEarnRecords(scope,storage)
  storage.setItem(key(scope),JSON.stringify([record,...rows.filter(r=>r.id!==record.id)]))
  if(typeof window!=='undefined')window.dispatchEvent(new Event(POCKET_EARN_UPDATED))
}
const client=createPublicClient({chain:xLayer,transport:http('https://rpc.xlayer.tech',{timeout:12000,retryCount:0})})
export async function recoverEarnRecord(record:EarnRecord, reader:Pick<typeof client,'getTransaction'|'getTransactionReceipt'|'getChainId'>=client, resolveAttempt?:EarnAttemptResolver):Promise<EarnRecord> {
  if(!valid(record))throw Error('Invalid Earn activity')
  if(record.status==='confirmed'||record.status==='failed')return record
  const approval=record.stage==='approval'&&!record.hash&&!record.executionAttemptId
  let hash=approval?record.approvalHash:record.hash
  const attemptId=approval?record.approvalAttemptId:record.executionAttemptId
  if(!hash&&attemptId&&resolveAttempt){
    try{
      const result=await resolveAttempt(record.owner,attemptId)
      if(result.notSubmitted)return {...record,status:'failed'}
      if(result.hash&&/^0x[0-9a-f]{64}$/i.test(result.hash)){
        hash=result.hash;record=approval?{...record,approvalHash:hash}:{...record,hash}
      }
    }catch{return record}
  }
  // An interrupted signer with no hash is uncertain, never permission to resend.
  if(!hash)return {...record,status:'needs_review'}
  try{
    if(await reader.getChainId()!==196)return {...record,status:'needs_review'}
    const [tx,receipt]=await Promise.all([reader.getTransaction({hash}),reader.getTransactionReceipt({hash})])
    const expected=preparePocketEarnCall({...record,action:approval?'approve':record.action})
    if(tx.from.toLowerCase()!==record.owner.toLowerCase()||tx.to?.toLowerCase()!==expected.to.toLowerCase()||tx.input.toLowerCase()!==expected.data.toLowerCase()||tx.value!==0n){
      const proof=sponsoredEarnProof({...record,action:approval?'approve':record.action},tx,receipt)
      return {...record,status:proof==='success'?(approval?'approval_ready':'confirmed'):proof==='failed'?'failed':'needs_review'}
    }
    return {...record,status:receipt.status==='success'?(approval?'approval_ready':'confirmed'):'failed'}
  }catch{return record}
}
export async function recoverEarnActivity(scope:string, resolveAttempt?:EarnAttemptResolver, isCurrent:()=>boolean=()=>true) {
  for(const record of readEarnRecords(scope).filter(r=>r.status==='processing'||r.status==='needs_review')){
    if(!isCurrent())return
    const next=await recoverEarnRecord(record,client,resolveAttempt)
    const current=readEarnRecords(scope).find(r=>r.id===record.id)
    // Never overwrite a newer signer phase/hash with a stale recovery read.
    if(isCurrent()&&JSON.stringify(next)!==JSON.stringify(record)&&JSON.stringify(current)===JSON.stringify(record))saveEarnRecord(scope,next)
  }
}
export function earnActivityRows(records:EarnRecord[]):PocketActivityRow[] {
  return records.filter(valid).map(r=>({eventId:r.id,txHash:r.hash||'',chain:'xlayer',payer:r.action==='deposit'?r.owner:POCKET_EARN_POOL,recipient:r.action==='deposit'?POCKET_EARN_POOL:r.owner,memo:'',amount:r.amount,assetSymbol:r.symbol,ts:r.createdAt,source:r.action==='deposit'?'earn-deposit':'earn-withdraw',direction:r.action==='deposit'?'out':'in',contextLabel:r.symbol,paycrestStatus:r.status==='approval_ready'?'needs_review':r.status,activityLabel:r.action==='deposit'?'Added to Earn':'Withdrawn from Earn'}))
}
export function mergeEarnActivity(rows:PocketActivityRow[],records:EarnRecord[]) {
  const earned=earnActivityRows(records),ids=new Set(earned.map(r=>r.eventId))
  const direction=(r:PocketActivityRow)=>r.direction||(r.source==='wallet-deposit'?'in':r.source==='wallet-withdrawal'?'out':undefined)
  const asset=(r:PocketActivityRow)=>(r.assetSymbol||'USDC').toUpperCase().replace('USDT0','USDT')
  const confirmed=[...earned,...rows.filter(r=>r.source==='earn-deposit'||r.source==='earn-withdraw')]
  return [...rows.filter(r=>!ids.has(r.eventId)&&!confirmed.some(e=>e!==r&&e.txHash&&r.chain.toLowerCase()==='xlayer'&&r.txHash.toLowerCase()===e.txHash.toLowerCase()&&['wallet-deposit','wallet-withdrawal','wallet-transfer',e.source].includes(r.source||'')&&direction(r)===e.direction&&asset(r)===asset(e)&&Number(r.amount)===Number(e.amount))),...earned].sort((a,b)=>b.ts-a.ts)
}
