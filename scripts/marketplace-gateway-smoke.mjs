import {createMarketplaceCheckoutCollections} from '../api/marketplace/checkout-collections.ts'
import assert from 'node:assert/strict'
import {encodeAbiParameters,encodeEventTopics,parseAbi,padHex,zeroAddress} from 'viem'
import {createMarketplaceCollections} from '../api/marketplace/collections.ts'
import {createMarketplaceBook,createMarketplacePlan} from '../api/marketplace/accounting.ts'
import {BASE_STABLECOINS} from '../src/lib/baseStablecoins.ts'
import {EVM_BUSINESS_REVENUE,EVM_GAS_REIMBURSEMENT,EVM_PLATFORM_TREASURY as treasury} from '../src/lib/platformFees.ts'
const holding='0x'+'22'.repeat(20), payer='0x'+'11'.repeat(20),tx='0x'+'aa'.repeat(32),block='0x'+'bb'.repeat(32)
const token=BASE_STABLECOINS.USDC.address,minter='0x2222222d7164433c4c09b0b0d809a9b52c04c205'
const abi=parseAbi(['event Transfer(address indexed from,address indexed to,uint256 value)','event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)'])
const plan=createMarketplacePlan({projectId:'project_a',paymentId:'payment_a',network:'base',asset:'USDC',amount:'10',allocations:[
 {id:'share',sellerId:'seller_a',role:'seller',amount:'9',settlement:'wallet_usdc',beneficiaryId:'wallet_a'},
 {id:'commission',sellerId:'platform_a',role:'platform',amount:'1',settlement:'wallet_usdc',beneficiaryId:'wallet_b'}]})
function fixture(enabled=true,business=false){
 const book=createMarketplaceBook(plan)
 const createdAt=new Date(50000).toISOString(),expiresAt=new Date(150000).toISOString(),integrity='ab'.repeat(32)
 book.collectionCheckout={checkoutId:'session_a',projectId:plan.projectId,paymentId:plan.paymentId,holdingId:'holding_a',holdingRevision:'revision_a',holdingAddress:holding,amountUnits:'10000000',boundAt:50000,createdAt,expiresAt,checkoutIntegrity:integrity}
 let store={books:[book]}
 const targets=business?[holding,EVM_BUSINESS_REVENUE,EVM_GAS_REIMBURSEMENT]:[holding,treasury]
 const legs=targets.map((recipient,i)=>({recipient,units:business?['10000000','100000','5000'][i]:i?'30000':'10000000',domain:26,hash:'0x'+String(i+1).repeat(64)}))
 const logs=legs.flatMap(({recipient,units,hash},i)=>{
  const meta={blockHash:block,blockNumber:100n,transactionHash:tx,removed:false}
  return [{...meta,logIndex:i*2,address:token,topics:encodeEventTopics({abi,eventName:'Transfer',args:{from:zeroAddress,to:recipient}}),data:encodeAbiParameters([{type:'uint256'}],[BigInt(units)])},
   {...meta,logIndex:i*2+1,address:minter,topics:encodeEventTopics({abi,eventName:'AttestationUsed',args:{token,recipient,transferSpecHash:hash}}),data:encodeAbiParameters(['uint32','bytes32','bytes32','uint256'].map(type=>({type})),[26,padHex(payer),padHex(payer),BigInt(units)])}]
 })
 const session={sessionId:'session_a',projectId:plan.projectId,paymentId:plan.paymentId,payerId:'buyer_a',payerWallet:payer,holdingId:'holding_a',holdingRevision:'revision_a',holdingAddress:holding,network:'base',asset:'USDC',amountUnits:'10000000',transactionHash:tx,issuedAt:50,expiresAt:150,
 payerFees:{quoteId:'quote_a',treasuryAddress:treasury,platformFeeUnits:'25000',networkFeeUnits:'5000',treasuryUnits:'30000',totalUnits:'10030000'},
 gateway:{checkoutId:'session_a',paymentId:plan.paymentId,projectId:plan.projectId,quoteId:'quote_a',refundWallet:payer,transactionHash:tx,legs}}
 if(business)Object.assign(session.payerFees,{feeRoutingVersion:2,businessRevenueVersion:1,treasuryAddress:EVM_BUSINESS_REVENUE,platformFeeUnits:'100000',treasuryUnits:'105000',totalUnits:'10105000'})
 const journal={checkoutIntegrity:integrity,fees:session.payerFees,plan:session.gateway}
 const resolver=createMarketplaceCheckoutCollections({enabled:true,projectIds:[plan.projectId],
  holding:{id:'holding_a',revision:'revision_a',address:holding,billsAddress:'0x'+'33'.repeat(20)},read:async()=>store,
  verifyHolding:async()=>{},gatewayCheckout:async()=>journal,verifyPayerFees:async()=>{throw Error('Wrong route')},
  readCheckout:async()=>({id:'session_a',partnerId:plan.projectId,createdAt,expiresAt,integrity,amount:'10',recipient:holding,kind:'usdc_request',network:'base',asset:'USDC',feePayer:'payer',environment:'live',
   payment:{txHash:tx,referenceType:'evm_tx_hash',status:'paid',amount:'10',network:'base',payer,confirmedAt:new Date(100000).toISOString()}})})
 const service=createMarketplaceCollections({gatewayCollections:!!enabled,enabled:true,holding:{id:'holding_a',revision:'revision_a',address:holding,billsAddress:'0x'+'33'.repeat(20)},resolveSession:enabled==='adapter'?resolver.resolveSession:async()=>session,read:async()=>structuredClone(store),mutate:async fn=>store=fn(structuredClone(store)),now:()=>200000,
 chain:{getChainId:async()=>8453,getBlock:async()=>({number:100n,hash:block,timestamp:100n}),getTransactionReceipt:async()=>({transactionHash:tx,status:'success',blockNumber:100n,blockHash:block,logs})}})
 return {journal,logs,session,verify:()=>service.verify(plan.projectId,plan.paymentId),book:()=>store.books[0]}
}
const business=fixture('adapter',true)
await business.verify()
assert.equal(business.book().collectionProof.session.payerFees.treasuryAddress,EVM_BUSINESS_REVENUE)
assert.deepEqual(business.book().balances.map(b=>b.pending),['9000000','1000000'])
const wrong=fixture('adapter',true)
wrong.session.payerFees.treasuryAddress=treasury
await assert.rejects(wrong.verify)
assert.equal(wrong.book().fundingEvidence,undefined)
const bound=fixture('adapter')
await bound.verify()
assert.equal(bound.book().collectionStatus,'finalized')
const swapped=fixture('adapter')
swapped.journal.checkoutIntegrity='cd'.repeat(32)
await assert.rejects(swapped.verify,/integrity changed/)
const good=fixture()
await good.verify()
await good.verify()
assert.equal(good.book().refundCollection.payerWallet,payer)
assert.deepEqual(good.book().balances.map(b=>[b.pending,b.available]),[['9000000','0'],['1000000','0']])
await assert.rejects(fixture(false).verify,/not authorized/)
for(const damage of [
 f=>delete f.session.gateway,f=>f.logs.pop(),f=>f.logs.splice(2,1),f=>f.logs[1].removed=true,
 f=>f.logs[1].address=holding,f=>f.logs[3].blockHash=tx,f=>f.session.gateway.checkoutId='other',
 f=>f.session.gateway.legs[0].hash=tx,f=>f.session.gateway.legs[1].domain=6,
 f=>f.session.gateway.refundWallet=holding,f=>f.session.payerFees.totalUnits='10000000',
 f=>f.logs[0].data=f.logs[2].data,f=>f.logs.push(f.logs[1]),f=>f.session.expiresAt=99]){
 const f=fixture();damage(f);await assert.rejects(f.verify);assert.equal(f.book().fundingEvidence,undefined)
}
console.log('PASS Gateway collection fixtures, fee evidence, finality, replay and refund identity')
