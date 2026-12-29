import assert from 'node:assert/strict'
import {sellerWithdrawal as execute} from '../api/marketplace/seller-withdrawal.ts'
const projectId='dev_test123456',sellerId='psub_11111111-1111-1111-1111-111111111111'
const secret='hpl_payout_'+'z'.repeat(18),owner='user1',scope={projectId,sellerId},beneficiaryId='holder'
for(const bank of [false,true]){
 let intent,revoked=false,fee=1n,now=123456,calls=0
 const settlement=bank?'cash_balance':'wallet_usdc'
 const b={...scope,beneficiaryId,status:'active',kind:bank?'bank':'wallet',network:'base',asset:'USDC',last4:'1234',address:'0x'+'11'.repeat(20)}
 const book={plan:{projectId,paymentId:'payment',network:'base',asset:'USDC',allocations:[{id:'share',sellerId,role:'seller',amountUnits:'3000000'}]},fundingEvidence:'confirmed',balances:[{allocationId:'share',available:'2000000',pending:'1000000',reserved:'0',paid:'0',refunded:'0'}],operations:[]}
 const d={env:{['MARKETPLACE_SELLER_PAYOUT_KEY_'+projectId]:secret,MARKETPLACE_INSTRUCTIONS_ENABLED:'true',MARKETPLACE_BANK_PAYOUTS_ENABLED:'true',MARKETPLACE_BANK_WORKER_ENABLED:'true',MARKETPLACE_WALLET_WORKER_ENABLED:'true'},
  now:()=>now,ledger:async()=>({books:[book],[bank?'bankBeneficiaries':'walletBeneficiaries']:[b]}),
  identities:async()=>({links:revoked?[]:[{...scope,owner,consentedAt:100}],subaccounts:[{...scope,settlement}]}),
  read:async()=>intent,write:async(k,f)=>intent=f(intent),resolve:async token=>token===secret?{active:true,capabilities:['marketplace_payments'],scopes:['marketplace:payout'],credentialId:'approved_id',projectId}:null,
  destination:async()=>{},approve:async(t,u)=>t==='approved'&&u===owner,service:()=>({
   createWithdrawalQuote:async(token,input)=>{
    assert.equal(token,secret);const id=input.operationId
    assert.equal(input.role,'seller')
    const net=String(1000000n-fee)
    return {paymentId:'payment',quoteId:'quote',asset:'USDC',sellerId,role:'seller',operationId:id,beneficiaryId,quotedDebitUnits:'1000000',expiresAt:now+100,...(bank?{conversionUnits:net,ngnMinor:'150000',currency:'NGN'}:{quotedRecipientUnits:net,recipient:b.address})}
   },
   reserveWithdrawal:async(token,key,payload)=>{
    const id=payload.businessReference;assert.equal(token,secret);assert.equal(key,id);assert.equal(payload.quoteId,'quote')
    calls++;book.operations.push({id,kind:'payout',status:'reserved'})
    if(bank)throw Error('Response lost')
    return {operationId:id,status:'reserved'}
   }
  })}
 const call=(action,args={},token='',user=owner)=>execute(user,{action,...scope,...args},token,d)
 const quote=amount=>call('quote',{amount,beneficiaryId})
 assert.equal((await call('options')).balance,'2000000')
 await assert.rejects(call('options',{},'','foreign'))
 await assert.rejects(call('options',{role:'platform'}))
 await assert.rejects(quote('2.01'),/balance/)
 await assert.rejects(quote('0.999999'),/Minimum/)
 await assert.rejects(quote('1'),/Minimum/)
 fee=0n
 const q=await quote('1')
 const confirm=(id,token='approved')=>call('confirm',{id},token)
 await assert.rejects(confirm(q.id,'bad'),/approval/)
 await assert.rejects(confirm('invalid'),/expired/)
 revoked=true
 await assert.rejects(confirm(q.id))
 revoked=false
 now+=101
 await assert.rejects(confirm(q.id),/expired/)
 const fresh=await quote('1')
 await Promise.allSettled([confirm(fresh.id),confirm(fresh.id)])
 assert.equal((await confirm(fresh.id)).status,'submitted')
 assert.equal(calls,1)
 book.operations[0].status='settled'
 assert.equal((await confirm(fresh.id)).status,'settled')
 assert(!JSON.stringify(intent).includes(secret))
 d.env['MARKETPLACE_SELLER_PAYOUT_KEY_'+projectId]=''
 await assert.rejects(call('options'))
}
console.log('PASS seller bank and wallet boundaries, cross-account isolation, approval, quote expiry, concurrency and reconciliation')
