import assert from 'node:assert/strict'
import {readSendAttempts,saveSendAttempt,updateSendAttempt,migrateLegacySends,mergeSendActivity} from '../src/pocket/lib/pocketSendAttempts.ts'
const values=new Map();const storage={get length(){return values.size},key:i=>[...values.keys()][i]??null,getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k),clear:()=>values.clear()};globalThis.localStorage=storage;globalThis.window={localStorage:storage,dispatchEvent:()=>{}}
const {saveActivePocketBankPayout,saveActivePocketBankPayoutAcceptance,readPendingBankPayouts,detachActivePocketBankPayout,clearActivePocketBankPayout}=await import('../src/pocket/lib/pocketBankPayoutState.ts')
const base={owner:'alice@test',network:'base',sourceAddress:'0x1111111111111111111111111111111111111111',recipient:'0x2222222222222222222222222222222222222222',amount:'1',fingerprint:'test',context:'send',state:'submitted',challengeId:'challenge',transactionId:'transaction',txHash:'',createdAt:Date.now()-72*3600000,updatedAt:Date.now()-72*3600000}
saveSendAttempt({...base,idempotencyKey:'first'},storage);saveSendAttempt({...base,idempotencyKey:'second'},storage);saveSendAttempt({...base,owner:'bob@test',idempotencyKey:'first'},storage)
assert.equal(readSendAttempts('alice@test',storage).length,2);assert.equal(readSendAttempts('bob@test',storage).length,1);assert.equal(readSendAttempts('nobody@test',storage).length,0)
updateSendAttempt('alice@test','first',{state:'confirmed',txHash:'0xabc'},storage);updateSendAttempt('alice@test','first',{state:'submitted'},storage)
assert.equal(readSendAttempts('alice@test',storage).find(r=>r.idempotencyKey==='first').state,'confirmed');assert.equal(readSendAttempts('alice@test',storage).find(r=>r.idempotencyKey==='second').state,'submitted');assert.equal(readSendAttempts('bob@test',storage)[0].state,'submitted')
const rows=mergeSendActivity([],readSendAttempts('alice@test',storage));assert.equal(rows.length,2);assert.equal(rows.find(r=>r.txHash==='0xabc').paycrestStatus,'confirmed');assert.equal(mergeSendActivity([rows.find(r=>r.txHash==='0xabc')],readSendAttempts('alice@test',storage)).length,2)
storage.setItem('pocket:evm-send:operation:v1',JSON.stringify({...base,idempotencyKey:'legacy'}));migrateLegacySends('wrong@test',{base:{address:'0xother'}},storage);assert.ok(storage.getItem('pocket:evm-send:operation:v1'));migrateLegacySends('alice@test',{base:{address:base.sourceAddress}},storage);assert.equal(readSendAttempts('alice@test',storage).length,3);assert.equal(storage.getItem('pocket:evm-send:operation:v1'),null)
saveActivePocketBankPayout('bank-one','0xhash','alice@test',base.sourceAddress);saveActivePocketBankPayoutAcceptance('bank-two',{challengeId:'c',transactionId:'t'},'alice@test',base.sourceAddress);detachActivePocketBankPayout('bank-two');assert.equal(readPendingBankPayouts('alice@test').length,2);clearActivePocketBankPayout('bank-one');assert.equal(readPendingBankPayouts('alice@test')[0].intentId,'bank-two');assert.equal(readPendingBankPayouts('bob@test').length,0)
console.log('PASS per-account durable sends, >24h recovery, exact-attempt settlement, terminal monotonicity, Activity deduplication, ownership-checked migration, independent bank payout recovery.')
const confirmed=readSendAttempts('alice@test',storage).find(r=>r.state==='confirmed');const observed={...rows.find(r=>r.txHash==='0xabc'),paycrestStatus:'pending'};assert.equal(mergeSendActivity([observed],[confirmed])[0].paycrestStatus,'confirmed');assert.equal(mergeSendActivity([{...observed,source:'request'}],[confirmed])[0].paycrestStatus,'pending');console.log('PASS receipt proof advances ordinary Activity, without marking request settlement paid.');

const policyError='Circle email wallet executeEvmPayment/polygon failed: Entity needs to setup paymaster policy in developer console before sending transaction on mainnet · code 155509 · HTTP 400';
for(const [id,patch,expected] of [['policy',{},'failed'],['timeout',{error:'Response lost'},'preparing'],['challenge',{challengeId:'known'},'preparing'],['hash',{txHash:'0xabc'},'preparing']]){
 saveSendAttempt({...base,owner:'repair@test',network:'polygon',idempotencyKey:id,state:'preparing',challengeId:'',transactionId:'',error:policyError,...patch},storage);
 assert.equal(readSendAttempts('repair@test',storage).find(r=>r.idempotencyKey===id).state,expected);
}
console.log('PASS explicit pre-challenge policy rejection repairs to failed; timeout and known transaction evidence remain intact.');
for(const [id,patch,expected] of [
 ['unsigned',{},'failed'],['unknown',{error:'Failed to fetch'},'preparing'],
 ['challenge',{challengeId:'relay:x'},'preparing'],['transaction',{transactionId:'x'},'preparing'],
 ['hash',{txHash:'x'},'preparing'],['request',{context:'request:1'},'preparing'],
 ['base',{network:'base'},'preparing'],['signed',{},'preparing']
]){
 if(id==='signed')storage.setItem('pocket:solana-relay:pending:'+base.sourceAddress,'{}')
 saveSendAttempt({...base,network:'solana',owner:'sol@test',idempotencyKey:id,state:'preparing',challengeId:'',transactionId:'',error:'Network fees changed. Review the refreshed quote.',...patch},storage)
 const attempts=readSendAttempts('sol@test',storage)
 assert.equal(attempts.find(r=>r.idempotencyKey===id).state,expected,id)
 const failed=mergeSendActivity([],attempts).find(r=>r.eventId==='send:unsigned')
 assert.equal(failed.paycrestStatus,'failed')
 assert.match(failed.failureReason,/Fees changed/)
}
console.log('PASS rejected Solana preparation repaired without changing ambiguous, signed or unrelated transfers')
