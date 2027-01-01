import assert from 'node:assert/strict'
import {payoutReady,prepareXPayCash,cashRoute,merchantAccounts,merchantBinding} from '../api/pocket/xpay-cash.ts'
import {dispatchOnce} from '../api/pocket/xpay-payment.ts'
const projectId='dev_abcdefgh',sellerId='psub_'+crypto.randomUUID(),owner='merchant',payer='customer'
const id='xp_'+crypto.randomUUID(),key=crypto.randomUUID()
const terminal={id,destinationIds:[],name:'Test shop',owner,cashAccount:{projectId,sellerId,commissionBps:250,settlement:'wallet_usdc',beneficiaryId:'seller',commissionBeneficiaryId:'platform'}}
const env=Object.fromEntries(['MARKETPLACE_POCKET_CASH_CHECKOUT','MARKETPLACE_COLLECTIONS_ENABLED','MARKETPLACE_GATEWAY_REVIEWS','POCKET_BUSINESS_REVENUE_V1','XPAY_GATEWAY_DELIVERY_ENABLED'].map(k=>[k,'true']))
env['XPAY_COLLECTION_KEY_'+projectId]='hpl_xpay_'+'x'.repeat(32)
const walletBeneficiaries=['seller','platform'].map(beneficiaryId=>({sellerId,projectId,beneficiaryId,kind:'wallet',network:'base',asset:'USDC',status:'active'}))
let payment,order
const d={env,ready:()=>true,terminal:async()=>terminal,kyc:async who=>assert.equal(who,payer),resolve:async()=>({active:true,scopes:['marketplace:create','marketplace:release'],projectId,capabilities:['marketplace_payments']}),
 identities:async()=>({subaccounts:[{projectId,sellerId,name:'Shop',market:'Marketplace',settlement:'wallet_usdc',commissionBps:250}],links:[{projectId,sellerId,owner,consentedAt:1}]}),
 ledger:async()=>({walletBeneficiaries}),destination:async(_,row)=>{if(row.beneficiaryId!==row.role)throw Error('wrong owner')},bind:async b=>order=b,
 service:()=>({createPayment:async(token,k,body)=>{payment=body;return {plan:{projectId,paymentId:k,amountUnits:'10000000'}}},
 createCheckout:async(token,{paymentId})=>({network:'base',asset:'USDC',amount:'10',paymentId,checkoutId:'chk_abcde123',checkoutUrl:'/pay/c/chk_abcde123?attempt=test'})})}
const req={id,amount:'10',key}
const result=await prepareXPayCash(payer,req,d)
assert.deepEqual(result,{ok:true,checkoutId:'chk_abcde123'})
assert.equal(order.payer,payer)
assert.equal(order.merchant,owner)
assert.deepEqual(payment.allocations.map(a=>[a.amount,a.role]),[['9.75','seller'],['0.25','platform']])
const prior=order.paymentId
await prepareXPayCash(payer,req,d)
assert.equal(order.paymentId,prior)
await assert.rejects(prepareXPayCash(owner,req,d))
for(const extra of [{asset:'USDT'},{beneficiaryId:'foreign'},{network:'solana'},{amount:'0.0000001'},{amount:'-1'},{amount:'0'}])await assert.rejects(prepareXPayCash(payer,{...req,...extra},d))
await assert.rejects(cashRoute({...terminal,owner:'attacker'},d))
await assert.rejects(cashRoute(terminal,{...d,env:{...env,MARKETPLACE_GATEWAY_REVIEWS:'false'}}))
await assert.rejects(cashRoute(terminal,{...d,ledger:async()=>({walletBeneficiaries:[]})}))
let calls=0
const submit=async(url,options)=>{calls++;assert.equal(url,'https://gateway-api.circle.com/v1/transfer?enableForwarder=true');assert.equal(options.method,'POST');throw Error('timeout')}
await dispatchOnce({request:[],until:0},submit)
assert.equal(calls,0)
await assert.rejects(dispatchOnce({request:[],until:Date.now()+5000},submit))
assert.equal(calls,1)
console.log('PASS XPay cash route, allocation, replay identity, owner isolation, disabled routes, no retry after timeout')

const [a]=await merchantAccounts(owner,d)
assert.deepEqual(Object.keys(a).sort(),['commissionBps','key','market','name'])
assert.deepEqual(await merchantBinding(owner,a.key,d),terminal.cashAccount)
assert.deepEqual(await merchantAccounts('other',d),[])
await assert.rejects(merchantBinding('other',a.key,d))
const stale=await d.identities()
stale.subaccounts[0].commissionBps=350
await assert.rejects(cashRoute(terminal,{...d,identities:async()=>stale}))
await assert.rejects(cashRoute({...terminal,cashAccount:{...terminal.cashAccount,settlement:'cash_balance'}},d))
await assert.rejects(merchantBinding(owner,a.key,{...d,identities:async()=>stale}))
assert.deepEqual(await merchantAccounts(owner,{...d,ready:()=>false}),[])
assert.deepEqual(await merchantAccounts(owner,{...d,destination:async()=>{}}),[])
assert.deepEqual(await merchantAccounts(owner,{...d,ledger:async()=>({walletBeneficiaries:walletBeneficiaries.slice(0,1)})}),[])
console.log('PASS verified account selection, private fields, changed commission, wrong owner, ambiguous accounts and missing payout setup')

const payoutEnv={MARKETPLACE_INSTRUCTIONS_ENABLED:'true',MARKETPLACE_BANK_FEE_POLICY_VERIFIED:'true',MARKETPLACE_BANK_PAYOUTS_ENABLED:'true',MARKETPLACE_BANK_WORKER_ENABLED:'true',MARKETPLACE_BANK_ENCRYPTION_KEY:'a'.repeat(64),MARKETPLACE_WALLET_WORKER_ENABLED:'true',MARKETPLACE_MAX_NETWORK_FEE_UNITS:'500',MARKETPLACE_PROVIDER_SURCHARGE_BPS:'0',['MARKETPLACE_SELLER_PAYOUT_KEY_'+projectId]:'hpl_payout_'+'x'.repeat(32)}
const authorized=async()=>({active:true,projectId,capabilities:['marketplace_payments'],scopes:['marketplace:payout']})
const ready=(change={},route='cash_balance',commission=250,resolve=authorized)=>payoutReady(projectId,route,commission,{...payoutEnv,...change},resolve)
assert.equal(await ready(),true)
assert.equal(await ready({MARKETPLACE_WALLET_WORKER_ENABLED:'false'}),false)
assert.equal(await ready({MARKETPLACE_WALLET_WORKER_ENABLED:'false'},'cash_balance',0),true)
assert.equal(await ready({MARKETPLACE_BANK_FEE_POLICY_VERIFIED:'false'}),false)
assert.equal(await ready({MARKETPLACE_BANK_FEE_POLICY_VERIFIED:'false'},'wallet_usdc'),true)
assert.equal(await ready({MARKETPLACE_MAX_NETWORK_FEE_UNITS:''},'wallet_usdc'),false)
assert.equal(await ready({},'wallet_usdc',0,async()=>null),false)
await assert.rejects(prepareXPayCash(payer,req,{...d,ready:async()=>false}))
console.log('PASS disabled payout credentials, gas policy, bank setup and commission routing')
