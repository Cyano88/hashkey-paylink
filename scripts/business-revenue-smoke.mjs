import assert from 'node:assert/strict'
import {getAddress} from 'viem'
import {PublicKey} from '@solana/web3.js'
import {EVM_BUSINESS_REVENUE,SOLANA_BUSINESS_REVENUE,EVM_GAS_REIMBURSEMENT,SOLANA_GAS_REIMBURSEMENT,EVM_PLATFORM_TREASURY,SOLANA_PLATFORM_TREASURY,checkoutEvmTransfers,checkoutSolanaTransfers} from '../src/lib/platformFees.ts'
import {createPaymentFeeQuote,verifyPaymentFeeQuote} from '../api/payment-fee-quotes.ts'
import {validateMerchantPaymentFees} from '../src/lib/merchantPaymentFees.ts'
import {validatePayerCheckoutFees} from '../src/lib/payerCheckoutFees.ts'
import {paymentBalanceError} from '../api/payment-balance-error.ts'
const secret='test-only-business-revenue-'.repeat(2)
assert.equal(getAddress(EVM_BUSINESS_REVENUE),'0x4f5974c9cC99De613Be72fa9da5d2a2c9603c15A')
assert.equal(new PublicKey(SOLANA_BUSINESS_REVENUE).toBase58(),'A8pMEiBhgJU8b6mfkDSEK9zfU1q9ZjC6rxXy1WNx4G6m')
assert.ok(PublicKey.isOnCurve(new PublicKey(SOLANA_BUSINESS_REVENUE).toBytes()))
const base={walletId:'wallet',walletAddress:'0x'+'11'.repeat(20),recipient:'0x'+'22'.repeat(20),purpose:'payment',amountUnits:'100000000',chain:'base',checkoutId:'chk_business1',asset:'USDC',mode:'gross'}
function issue(binding,merchant=true,exempt=false){
 const signed=createPaymentFeeQuote(binding,20000n,exempt,10000,secret,merchant)
 return verifyPaymentFeeQuote(signed.token,binding,10001,secret)
}
for(const chain of ['base','solana'])for(const asset of ['USDC','USDT'])for(const mode of ['gross','net']){
 const binding={...base,chain,asset,mode,checkoutId:mode==='gross'?base.checkoutId:'pos_shop1234'}
 const q=issue(binding)
 assert.equal(q.feeBps,100)
 assert.equal(q.platformFeeUnits,'1000000')
 assert.equal(q.totalUnits,mode==='gross'?'101020000':'100000000')
 assert.equal(q.recipientUnits,mode==='gross'?'100000000':'98980000')
 const transfers=route=>chain==='base'?checkoutEvmTransfers(route,BigInt(route.platformFeeUnits),20000n):checkoutSolanaTransfers(route,BigInt(route.platformFeeUnits),20000n,SOLANA_GAS_REIMBURSEMENT)
 assert.deepEqual(transfers(q),[{recipient:chain==='base'?EVM_BUSINESS_REVENUE:SOLANA_BUSINESS_REVENUE,units:1000000n},{recipient:chain==='base'?EVM_GAS_REIMBURSEMENT:SOLANA_GAS_REIMBURSEMENT,units:20000n}])
 const old=issue(binding,false)
 assert.equal(old.feeBps,25)
 assert.equal(transfers(old)[0].recipient,chain==='base'?EVM_PLATFORM_TREASURY:SOLANA_PLATFORM_TREASURY)
 assert.equal(issue({...binding,checkoutId:undefined}).businessRevenueVersion,undefined)
 assert.equal(issue({...binding,purpose:'wallet-send',checkoutId:undefined}).feeBps,0)
 assert.equal(issue(binding,true,true).feeBps,0)
}
const q=issue(base)
assert.equal(paymentBalanceError(101000000n,100000000n,20000n,'gross',false,'USDC',q).feeDetails.totalUnits,'101020000')
assert.throws(()=>issue({...base,recipient:EVM_BUSINESS_REVENUE}))
assert.throws(()=>checkoutSolanaTransfers(q,1n,1n,SOLANA_BUSINESS_REVENUE))
const fee={businessRevenueVersion:1,payer:'merchant',platformFee:'1',networkFee:'0.02',netAmount:'98.98'}
validateMerchantPaymentFees('100',fee,6)
assert.throws(()=>validateMerchantPaymentFees('100',{...fee,businessRevenueVersion:undefined},6))
const evidence={...q,quoteId:q.id,treasuryAddress:EVM_BUSINESS_REVENUE}
assert.equal(validatePayerCheckoutFees('100',evidence).businessRevenueVersion,1)
assert.throws(()=>validatePayerCheckoutFees('100',{...evidence,treasuryAddress:EVM_PLATFORM_TREASURY}))
console.log('PASS Business-only fee routing, Personal isolation, old receipts, gas separation, balance checks')
