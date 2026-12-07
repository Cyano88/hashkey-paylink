import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';
import {createCheckoutSelectionHandler,claimCheckoutSelectionPayment} from '../api/checkout-selection.ts';import {checkoutSelectionChildPolicy} from '../api/checkout-selection-policy.ts';import {checkoutStablecoins} from '../src/lib/checkoutStablecoins.ts';
const refund='0x'+'1'.repeat(40),merchant='0x'+'2'.repeat(40),payer='0x'+'3'.repeat(40),secret='s'.repeat(40);
let store={sessions:{},keys:{}},calls=[],bankCalls=0;
const policy={partnerId:'dev_methods',environment:'live',checkoutMode:'human',settlementMode:'ngn',capabilities:['hosted_checkout'],merchantName:'Merchant',allowedOrigins:['https://store.test'],defaultNetwork:'base',paymentOptions:[{network:'base',recipient:refund}],stablecoinPaymentOptions:['base','arc','arbitrum','polygon','ethereum','solana'].map(network=>({network,recipient:merchant})),nairaSettlement:{refundAddress:refund},bscCheckout:{recipient:merchant,assets:checkoutStablecoins('bsc').map(a=>a.address.toLowerCase())},xlayerCheckout:{recipient:merchant,assets:checkoutStablecoins('xlayer').map(a=>a.address.toLowerCase())}};
let allowPilot=true
const deps={lunchroomCeloPilot:async()=>allowPilot,now:Date.now,ready:()=>true,secret:()=>secret,read:async()=>structuredClone(store),mutate:async f=>(store=f(structuredClone(store))),policy:async()=>policy,currentPolicy:async()=>policy,enabled:()=>true,cashPayer:async()=>({owner:'payer',address:payer})};
let rejectCash=false;
const h=createCheckoutSelectionHandler(async(p,r)=>{if(rejectCash&&r.cashPayer)throw Error("KYB: Complete or resubmit KYB verification to create orders");const child=checkoutSelectionChildPolicy(p,r);calls.push(child);if(child.settlementMode==='ngn')bankCalls++;const id='chk_method'+calls.length+'12345678';return {checkoutId:id,checkoutUrl:'/pay/c/'+id}},deps);
async function req(method,body={},query={},key='method-separation-test-001'){let code=200,data;await h({method,body,query,headers:{'idempotency-key':key}},{setHeader(){},status(n){code=n;return this},json(d){data=d;return this},sendStatus(n){code=n}});return {code,data}}
const create=key=>req('POST',{currency:'NGN',amount:'2000',returnUrl:'https://store.test/order'},{},key);
for(const network of ['base','arc','arbitrum','polygon','ethereum','solana','bsc','xlayer']){
 const made=await create('method-route-'+network+'-0001');assert.equal(made.code,201,JSON.stringify(made));const asset=network==='arc'?'USDC':'USDT';assert(made.data.checkout.options.some(o=>o.network===network&&o.asset===asset&&!o.unavailableReason));
 const selected=await req('POST',{network,asset},{id:made.data.checkoutId,action:'select-payment'});assert.equal(selected.code,200,JSON.stringify(selected));const child=calls.at(-1);assert.equal(child.settlementMode,'usdc');assert.equal(child.nairaSettlement,undefined);assert.equal(child.defaultNetwork,network);if(!['bsc','xlayer'].includes(network))assert.deepEqual(child.paymentOptions,[{network,recipient:merchant}]);else assert.equal(child[network==='bsc'?'bscCheckout':'xlayerCheckout'].recipient,merchant);
}
assert.equal(bankCalls,0,'Stablecoin routing must never prepare a bank payout');
const rejectedOrder=await create('method-reject-kyb-0001')
const rejectedQuery={id:rejectedOrder.data.checkoutId,action:'select-payment'}
rejectCash=true
const rejection=await req('POST',{paymentMethod:'cash_balance',network:'base',asset:'USDC'},rejectedQuery)
assert.equal(rejection.data.code,'CASH_SETTLEMENT_UNAVAILABLE')
assert.equal(rejection.data.error,'Cash balance is unavailable for this payment.')
const fallback=await req('POST',{paymentMethod:'stablecoins',network:'base',asset:'USDC'},rejectedQuery)
assert.equal(fallback.code,200)
assert.equal(calls.at(-1).settlementMode,'usdc')
rejectCash=false
const cashMade=await create('method-cash-switch-0001'),id=cashMade.data.checkoutId,q={id,action:'select-payment'};
const stable=await req('POST',{network:'polygon',asset:'USDT'},q),old=stable.data.selectedCheckoutId;
const cash=await req('POST',{network:'base',asset:'USDC',paymentMethod:'cash_balance',expectedCheckoutId:old},q);assert.equal(cash.code,200,JSON.stringify(cash));assert.equal(cash.data.settlementMode,'ngn');assert.equal(cash.data.checkout.paymentMethod,'cash_balance');assert.equal(calls.at(-1).nairaSettlement.refundAddress,payer);assert.equal(bankCalls,1);
// Round trips keep the order and immutable cash child, and retire each inactive child.
const cashId=cash.data.selectedCheckoutId;
for(const network of ['base','arc','arbitrum','polygon','ethereum','solana','bsc','xlayer']){
 const switched=await req('POST',{network,asset:'USDC',paymentMethod:'stablecoins',expectedCheckoutId:cashId},q);
 assert.equal(switched.code,200,JSON.stringify(switched));assert.equal(switched.data.checkoutId,id);assert.equal(switched.data.settlementMode,'usdc');assert.equal(switched.data.checkout.paymentMethod,'stablecoins');
 await assert.rejects(()=>claimCheckoutSelectionPayment(cashId,deps),/changed/);
 const restored=await req('POST',{network:'base',asset:'USDC',paymentMethod:'cash_balance',expectedCheckoutId:switched.data.selectedCheckoutId},q);
 assert.equal(restored.code,200,JSON.stringify(restored));assert.equal(restored.data.selectedCheckoutId,cashId);assert.equal(restored.data.checkout.canChange,true);
 await assert.rejects(()=>claimCheckoutSelectionPayment(switched.data.selectedCheckoutId,deps),/changed/);
}
assert.equal(bankCalls,1,'Switching back to cash must reuse the provider order');
await assert.rejects(()=>claimCheckoutSelectionPayment(old,deps),/changed/);await claimCheckoutSelectionPayment(cash.data.selectedCheckoutId,deps);
assert.equal((await req('POST',{network:'base',asset:'USDC',paymentMethod:'cash_balance'},q)).code,200);assert.equal(bankCalls,1);assert.equal((await req('POST',{network:'polygon',asset:'USDT'},q)).code,409);
// A second account cannot take over cash-bound orders, including while cash is inactive.
const isolated=await create('method-owner-test-0001'),oq={id:isolated.data.checkoutId,action:'select-payment'};
const owned=await req('POST',{network:'base',asset:'USDC',paymentMethod:'cash_balance'},oq);
const wrong=createCheckoutSelectionHandler(async()=>{throw Error('Must not create a child')},{...deps,cashPayer:async()=>({owner:'other',address:merchant})});
let wrongCode=200;await wrong({method:'POST',body:{network:'base',asset:'USDC',paymentMethod:'stablecoins',expectedCheckoutId:owned.data.selectedCheckoutId},query:oq,headers:{}},{setHeader(){},status(n){wrongCode=n;return this},json(){return this}});assert.equal(wrongCode,409);
// Unknown bank preparation outcomes remain reserved; retry is recovery-only, not a new bank order.
const uncertain=await create('method-uncertain-0001'),uq={id:uncertain.data.checkoutId,action:'select-payment'};let attempts=[];
const fails=createCheckoutSelectionHandler(async(p,r,recover)=>{attempts.push(recover);throw Error('provider timeout')},deps);
async function failSelect(body){let code=200;await fails({method:'POST',body,query:uq,headers:{}},{setHeader(){},status(n){code=n;return this},json(){return this}});return code}
const cashBody={network:'base',asset:'USDC',paymentMethod:'cash_balance'};
assert.equal(await failSelect(cashBody),409);assert.equal(await failSelect(cashBody),409);assert.deepEqual(attempts,[false,true]);assert.equal(await failSelect({network:'polygon',asset:'USDT'}),409);assert.equal(attempts.length,2);
policy.stablecoinPaymentOptions=[];delete policy.bscCheckout;delete policy.xlayerCheckout;
const only=await create('method-no-wallets-0001');assert.deepEqual(only.data.checkout.options,[]);assert.deepEqual(only.data.checkout.paymentMethods,['cash_balance']);assert.equal((await req('POST',{network:'base',asset:'USDC'},{id:only.data.checkoutId,action:'select-payment'})).code,409,'Refund address must never be used as a merchant wallet');assert.equal((await req('POST',{network:'base',asset:'USDC',paymentMethod:'cash_balance'},{id:only.data.checkoutId,action:'select-payment'})).code,200);
// Historical bank sessions keep their original signature and bank routing.
const legacy={id:'chks_'+'f'.repeat(24),defaultNetwork:'base',projectId:policy.partnerId,amount:'2000',title:'Legacy order',merchantName:'Merchant',returnUrl:'https://store.test/order',expiresAt:new Date(Date.now()+600000).toISOString(),options:[{network:'base',asset:'USDC',recipient:refund}],requestHash:'legacy',currency:'NGN',settlementMode:'ngn',integrity:''};
legacy.integrity=createHmac('sha256',secret).update(JSON.stringify([legacy.id,legacy.defaultNetwork,legacy.projectId,legacy.amount,legacy.title,legacy.merchantName,'',legacy.returnUrl,legacy.expiresAt,legacy.options.map(o=>[o.network,o.asset,o.recipient]),legacy.requestHash,null,'','',legacy.currency,legacy.settlementMode,[''],false])).digest('hex');store.sessions[legacy.id]=legacy;
assert.equal((await req('GET',{}, {id:legacy.id})).code,200);const oldBank=await req('POST',{network:'base',asset:'USDC'},{id:legacy.id,action:'select-payment'});assert.equal(oldBank.code,200,JSON.stringify(oldBank));assert.equal(calls.at(-1).settlementMode,'ngn');assert.equal(calls.at(-1).nairaSettlement.refundAddress,refund);
console.log('PASS method settlement: eight wallet networks, no bank calls for stablecoins, cash payer refunds, stable-to-cash switch, old-child lockout, replay, no refund-address fallback, bank-only merchant, legacy signature and bank routing. No live transfers.');


// Merchant credit checks bind to the signed checkout even after the project changes wallets.
policy.celoCheckout={recipient:merchant}
const auditOrder=await create('method-celo-credit-0001'), auditId=auditOrder.data.checkoutId
assert.equal(auditOrder.code,201)
const hash='0x'+'44'.repeat(32)
let creditTime=Math.floor(store.sessions[auditId].celoCredit.openedAt/1000), verified, permitted=true
const audit=createCheckoutSelectionHandler(async()=>assert.fail('Credit check created a child'),{...deps,
 policy:async()=>permitted?policy:null,
 verifyMerchantCngn:async(input)=>{verified=input;return {asset:'cNGN',network:'celo',amount:input.amount,hash,blockTimestamp:creditTime}},
})
async function checkCredit(){
 let code=200,data
 await audit({method:'POST',query:{id:auditId,action:'check-celo-credit'},body:{payer,hash,amount:'1',merchant:refund},headers:{}},
 {setHeader(){},status(n){code=n;return this},json(v){data=v;return this}})
 return {code,data}
}
policy.celoCheckout.recipient=refund
const snapshot=structuredClone(store.sessions[auditId])
assert.equal((await checkCredit()).code,200)
assert.deepEqual(verified,{payer,hash,merchant,amount:'2000'})
assert.deepEqual(store.sessions[auditId],snapshot)
creditTime-=60
assert.equal((await checkCredit()).code,409)
creditTime=Math.floor(Date.parse(snapshot.expiresAt)/1000)+1
assert.equal((await checkCredit()).code,409)
permitted=false
assert.equal((await checkCredit()).code,403)
permitted=true
store.sessions[auditId].celoCredit.recipient=refund
assert.equal((await checkCredit()).code,404)
console.log('PASS merchant credit endpoint: signed amount and original wallet, project authorization, time window, tamper rejection and no payment-state change.')

const {generatePrivateKey,privateKeyToAccount}=await import('viem/accounts')
const {merchantCreditApproval}=await import('../api/merchant-credit-approval.ts')
const signer=privateKeyToAccount(generatePrivateKey())
const first=(await create('method-celo-claim-first')).data.checkoutId
const second=(await create('method-celo-claim-second')).data.checkoutId
creditTime=Math.floor(Date.now()/1000)
async function claim(id,signedId=id){
 const rec=store.sessions[signedId]
 const signature=await signer.signTypedData(merchantCreditApproval(rec,rec.celoCredit.recipient,hash))
 let code=200,data
 await audit({method:'POST',query:{id,action:'claim-celo-credit'},body:{payer:signer.address,hash,signature},headers:{}},
 {setHeader(){},status(n){code=n;return this},json(v){data=v;return this}})
 return {code,data}
}
assert.equal((await claim(second,first)).code,409)
const claims=await Promise.all([claim(first),claim(second)])
assert.deepEqual(claims.map(a=>a.code).sort(),[200,409])
const winner=claims[0].code===200?first:second
assert.equal((await claim(winner)).code,200)
assert.equal((await req('POST',{network:'base',asset:'USDC'},{id:winner,action:'select-payment'})).code,409)
assert.equal((await req('GET',{},{id:winner,purpose:'status'})).data.status,'processing')
console.log('PASS Celo order signature, concurrent competing claims, same-order retry and payment lock.')

const {checkoutFillApproval}=await import('../api/merchant-credit-approval.ts')
const {readTextileCheckoutFill}=await import('../api/textile-checkout-fill.ts')
const {POCKET_CELO,TEXTILE_CELO_REACTOR}=await import('../src/pocket/lib/pocketCelo.ts')
const finalOrder=(await create('method-celo-filled-0002')).data.checkoutId
const rec=store.sessions[finalOrder], payoutHash='0x'+'77'.repeat(32)
const fill={rfqId:'rfq_example',swapHash:'0x'+'55'.repeat(32),debitUsdt:'1.475'}
const fillInput={...fill,payer:signer.address,amount:'2000',openedAt:rec.celoCredit.openedAt,expiresAt:rec.expiresAt,claim:'rfqc_fixture'}
const data={rfqId:fill.rfqId,status:'filled',chainId:42220,sellToken:POCKET_CELO.assets.USDT.address,buyToken:POCKET_CELO.assets.cNGN.address,taker:signer.address,buyAmount:'2000000000',sellAmount:'1475000',txHash:fill.swapHash,createdAt:new Date(fillInput.openedAt).toISOString()}
const response=fields=>async()=>Response.json({data:{...data,...fields}})
assert.deepEqual(await readTextileCheckoutFill(fillInput,response({})),fill)
for(const changed of [{status:'submitted'},{chainId:8453},{buyAmount:'1'},{taker:refund},{sellToken:data.buyToken},{createdAt:'2020-01-01'},{sellAmount:'0'}])await assert.rejects(readTextileCheckoutFill(fillInput,response(changed)))
const finish=createCheckoutSelectionHandler(async()=>assert.fail(),{...deps,readReviewedQuote:async()=>({review:{orderId:finalOrder,payer:signer.address,merchantCngn:rec.amount,debitUsdt:fill.debitUsdt}}),readTextileCheckoutFill:async()=>fill,verifyMerchantCngn:async()=>({blockTimestamp:Math.floor(fillInput.openedAt/1000)})})
async function complete(debitUsdt){
 const signature=await signer.signTypedData(checkoutFillApproval(rec,rec.celoCredit.recipient,payoutHash,{...fill,debitUsdt}))
 let code=200
 await finish({method:'POST',body:{payer:signer.address,hash:payoutHash,rfqId:fill.rfqId,signature},get(){},query:{id:finalOrder,action:'complete-celo-payment'}},{setHeader(){},status(n){code=n;return this},json(){return this}})
 return code
}
assert.equal(await complete('1.9'),409)
assert.equal(await complete(fill.debitUsdt),200)
assert.equal(await complete(fill.debitUsdt),200)
const paidStatus=(await req('GET',{},{id:finalOrder,purpose:'status'})).data
assert.equal(paidStatus.status,'paid');assert.equal(paidStatus.payment.amount,'1.475')
assert.deepEqual(paidStatus.merchantCredit,{asset:'cNGN',amount:'2000',txHash:payoutHash})
console.log('PASS signed USDT debit + cNGN settlement, provider mismatch rejection, repeat confirmation, distinct payer and merchant amounts.')

// Lunchroom reads the authenticated checkout status, independently matching its locked basket price.
const {createFoodDemoHandler}=await import('../api/food-demo.ts')
const basketId='e'.repeat(32)
let orders={orders:{[basketId]:{id:basketId,checkoutId:finalOrder,rail:'circle',asset:'USDC',orderPrice:{currency:'NGN',amount:'2000'},amount:'2000',settlementMode:'ngn',lines:[]}}}
let creditAmount='1999'
const food=createFoodDemoHandler({ready:()=>true,read:async()=>structuredClone(orders),mutate:async fn=>orders=fn(structuredClone(orders)),call:async()=>({...paidStatus,merchantCredit:{...paidStatus.merchantCredit,amount:creditAmount}})})
async function readBasket(){
 let result
 await food({method:'GET',query:{id:basketId}},{setHeader(){},status(){return this},json(value){result=value;return this}})
 return result.order
}
assert.equal((await readBasket()).status,'pending')
creditAmount='2000'
const basket=await readBasket()
assert.deepEqual([basket.status,basket.asset,basket.amount,basket.network],['paid','USDT','1.475','celo'])
console.log('PASS Lunchroom refuses a short merchant credit and displays the confirmed USDT debit on Celo.')

const {reviewCeloQuote,requestTextileQuote}=await import('../api/checkout-celo-quote.ts')
const testInput={orderId:finalOrder,payer:signer.address,amount:'2000',expiresAt:new Date(Date.now()+90000).toISOString()}
const payload={status:'quoted',rfqId:'rfq_review',claimToken:'rfqc_fixture',quote:{reactor:TEXTILE_CELO_REACTOR,taker:signer.address,buyAmount:'2000000000',takerPays:'1475000',expiresAt:new Date(Date.now()+45000).toISOString()},transactions:{swap:{chainId:42220,to:TEXTILE_CELO_REACTOR,data:'0x01020304',value:'0'}}}
let providerCalls=0, cache, retained
const ask=async(input)=>requestTextileQuote(input,async(url,init)=>{
 providerCalls++
 const body=JSON.parse(init.body)
 assert.deepEqual([body.buyAmount,body.sellToken,body.buyToken,body.taker],[payload.quote.buyAmount,POCKET_CELO.assets.USDT.address,POCKET_CELO.assets.cNGN.address,signer.address])
 return Response.json({data:payload})
},'')
const quoteDeps={now:Date.now,request:ask,mutate:async(k,fn)=>(cache=fn(cache)),retainQuote:async(q)=>{retained=q}}
const preview=await reviewCeloQuote(testInput,quoteDeps)
assert.equal(preview.debitUsdt,'1.475');assert.equal(preview.merchantCngn,'2000')
assert.equal(preview.claimToken,undefined);assert.equal(preview.swapData,undefined)
assert.equal(retained.claimToken,'rfqc_fixture');const {LOOPS_CELO_ATTRIBUTION_CODE}=await import('../api/celo-attribution.ts');const {fromDataSuffix}=await import('@celo/attribution-tags');assert.ok(fromDataSuffix(retained.swapData)?.codes.includes(LOOPS_CELO_ATTRIBUTION_CODE))
assert.deepEqual(await reviewCeloQuote(testInput,quoteDeps),preview);assert.equal(providerCalls,1)
await assert.rejects(requestTextileQuote(testInput,async()=>Response.json({data:{...payload,quote:{...payload.quote,buyAmount:'1999999999'}}}),''),/verified/)
await assert.rejects(requestTextileQuote(testInput,async()=>new Response(null,{status:401}),''),{code:'wallet_proof_required'})
const quoteOrder=(await create('method-celo-review-0005')).data.checkoutId
let seenRequest
const reviewer=createCheckoutSelectionHandler(async()=>assert.fail(),{...deps,checkoutCeloPayer:async()=>({owner:'external',address:signer.address}),reviewCeloQuote:async input=>{seenRequest=input;return preview}})
let quoteCode=200
await reviewer({method:'POST',query:{id:quoteOrder,action:'review-celo-payment'},body:{amount:'1',payer:refund},headers:{}},{setHeader(){},status(n){quoteCode=n;return this},json(){return this}})
assert.equal(quoteCode,200);assert.equal(seenRequest.payer,signer.address);assert.equal(seenRequest.amount,'2000')
console.log('PASS authenticated firm quote review, exact merchant amount, reuse, wallet proof challenge and private claim retention.')

const {createCeloQrSelection,readCeloQrCredits}=await import('../api/checkout-selection.ts')
const terminalId='xp_12345678-1234-1234-1234-123456789abc',destinationId='xpd_'+'a'.repeat(32)
const qrInput={partnerId:'xpay:'+terminalId+':1:'+destinationId,owner:'qr-payer',name:'Restaurant',recipient:merchant,amount:'2000',attempt:'qr-test-1'}
const qrSession=await createCeloQrSelection(qrInput,deps)
assert.deepEqual(await createCeloQrSelection(qrInput,deps),qrSession)
await assert.rejects(createCeloQrSelection({...qrInput,amount:'3000'},deps),/changed/)
const qrRecord=store.sessions[qrSession.checkoutId]
const qrFill={...fill,rfqId:'rfq_qr',swapHash:'0x'+'88'.repeat(32)},qrHash='0x'+'99'.repeat(32)
const qrSignature=await signer.signTypedData(checkoutFillApproval(qrRecord,merchant,qrHash,qrFill))
let qrOwner='someone-else'
const qrHandler=createCheckoutSelectionHandler(async()=>assert.fail(),{...deps,
  checkoutCeloPayer:async()=>({owner:qrOwner,address:signer.address}),
  readReviewedQuote:async()=>({review:{orderId:qrRecord.id,payer:signer.address,merchantCngn:'2000',debitUsdt:qrFill.debitUsdt}}),
  readTextileCheckoutFill:async()=>qrFill,verifyMerchantCngn:async()=>({blockTimestamp:Math.floor(qrRecord.celoCredit.openedAt/1000)})})
async function finishQr(){
 let code=200
 await qrHandler({method:'POST',query:{id:qrRecord.id,action:'complete-celo-payment'},body:{payer:signer.address,hash:qrHash,rfqId:qrFill.rfqId,signature:qrSignature}},{setHeader(){},status(n){code=n;return this},json(){return this}})
 return code
}
assert.equal(await finishQr(),403);qrOwner=qrInput.owner;assert.equal(await finishQr(),200)
const qrDest=[{owner:'restaurant-owner',recipient:merchant,terminalId,id:destinationId}]
const [entry]=await readCeloQrCredits('restaurant-owner',qrDest,deps)
assert.deepEqual([entry.asset,entry.amount,entry.hash,entry.merchantName],['cNGN','2000',qrHash,'Restaurant'])
assert.deepEqual(await readCeloQrCredits('different-owner',qrDest,deps),[])
console.log('PASS XPay restaurant checkout: NGN amount binding, QR retry, payer ownership, cNGN merchant history and owner isolation.')

let executeOrder=(await create('method-celo-send-recovery-0001')).data.checkoutId
let sends=0,pinOk=false,filled=false,clockOffset=0,reference,failed=false
const recoveredHash='0x'+'f1'.repeat(32)
const sending=createCheckoutSelectionHandler(async()=>assert.fail(),{...deps,now:()=>Date.now()+clockOffset,confirmedCeloFailure:async()=>failed,
 checkoutCeloPayer:async()=>({owner:'external',address:signer.address,walletId:'wallet1'}),
 consumePocketPaymentApproval:async()=>pinOk,
 celoPaymentRequest:async()=>({headers:{'privy-request-expiry':String(Date.now()+45000)}}),
 prepareCeloCheckoutGas:async()=>({networkFeeCelo:'0.001',gasCovered:true}),
 submitCeloPayment:async()=>{sends++;if(reference)return reference;throw Error('Lost response')},
 readReviewedQuote:async()=>({review:{debitUsdt:'1.475'}}),
 readTextileCheckoutFill:async()=>{if(!filled)throw Error('Pending');return {rfqId:'rfq_exec',swapHash:recoveredHash,debitUsdt:'1.475'}},
 verifyMerchantCngn:async({hash})=>{assert.equal(hash,recoveredHash);return {blockTimestamp:Math.floor(Date.now()/1000)}}
})
async function exercise(action,body={},merchant=false){
 let code=200,data
 await sending({method:merchant?'GET':'POST',query:{id:executeOrder,...(merchant?{purpose:'status'}:{action})},body,headers:{}},
 {setHeader(){},status(n){code=n;return this},json(v){data=v;return this}})
 return {code,data}
}
const sendBody={rfqId:'rfq_exec',signature:'fixture',approval:'fixture',fee:'0.001'}
assert.equal((await exercise('authorize-celo-payment',sendBody)).code,200)
assert.equal((await exercise('status-celo-payment')).data.status,'ready')
assert.equal((await exercise('send-celo-payment',sendBody)).code,409);assert.equal(sends,0)
pinOk=true
assert.equal((await exercise('send-celo-payment',{...sendBody,fee:'0.0001'})).code,409)
await Promise.all([exercise('send-celo-payment',sendBody),exercise('send-celo-payment',sendBody)])
assert.equal(sends,1);assert.equal((await exercise('status-celo-payment')).data.status,'processing')
clockOffset=3600000
assert.equal((await exercise('status-celo-payment')).data.status,'delayed')
assert.equal((await exercise('send-celo-payment',sendBody)).code,409)
filled=true
assert.equal((await exercise('',{},true)).data.status,'paid')
assert.equal((await exercise('status-celo-payment')).data.status,'paid')
assert.equal(sends,1)
console.log('PASS cancelled approval, missing PIN, higher fee, concurrent sends, lost response, merchant recovery after payer closes, and paid replay.')

clockOffset=0;filled=false;failed=true
executeOrder=(await create('method-celo-failed-0002')).data.checkoutId
reference={walletId:'wallet1',operation:'0x'+'cd'.repeat(32)}
assert.equal((await exercise('send-celo-payment',sendBody)).code,200)
assert.equal((await exercise('status-celo-payment')).data.status,'failed')
assert.equal((await exercise('',{},true)).data.status,'failed')
assert.equal((await exercise('send-celo-payment',sendBody)).code,409)
console.log('PASS delayed attempt stays locked, late credit recovers, verified failure persists for merchant and payer.')

allowPilot=false
const outside=await create('nonpilot-opted-in-celo-order')
assert.equal(outside.code,201)
assert.equal(outside.data.checkout.celoPriceReview,undefined)
console.log('PASS other merchants retain their existing payment options during the Lunchroom pilot.')
