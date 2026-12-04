import {build} from 'esbuild'
import assert from 'node:assert/strict'
const wallet='0x'+'2'.repeat(40),payer='0x'+'3'.repeat(40)
globalThis.fixture={owner:'merchant',approval:false,kyc:true,wallet,stores:new Map(),pos:[],intents:new Map()}
process.env.HASHPAYLINK_XPAY_HOSTED_ENABLED='true';process.env.HASHPAYLINK_BSC_CHECKOUT_ENABLED='true';process.env.HASHPAYLINK_XSTOCKS_CHECKOUT_ENABLED='true';process.env.HOSTED_CHECKOUT_SIGNING_SECRET='fixture-only-signing-secret-0000000000000000'
process.env.PRIVY_APP_ID='fixture';process.env.PRIVY_APP_SECRET='fixture';process.env.NG_POS_STORE='.codex-temp/xpay-real-usdc-'+Date.now()+'.json'
const mocks={
'@privy-io/server-auth':`export class PrivyClient{async verifyAuthToken(){return {userId:fixture.owner}}async getUserById(){return {linkedAccounts:[]}}}`,
'fx-quote.js':`export const readPocketPaycrestQuote=async()=>({rate:1500,source:'fixture',quotedAt:Date.now()})`,
'circle-pocket-action-journal.js':`export const recordCirclePocketAction=async()=>{}`,

'checkout-buyer-allowance.js':`export const checkCheckoutBuyerAllowance=async()=>{}`,
'render-durable-store.js':`export const writeDurableJson=async(k,v)=>fixture.stores.set(k,v);export const hasRenderDurableStore=()=>true;export const readDurableJson=async k=>structuredClone(fixture.stores.get(k));export const mutateDurableJson=async(k,fn)=>{const next=await fn(structuredClone(fixture.stores.get(k)));fixture.stores.set(k,next);return structuredClone(next)}`,
'privy-circle-link.js':`export const verifiedPrivyUser=async()=>({userId:fixture.owner,email:'fixture@example.invalid'});export const circleLinkKey=(o,n)=>o+':'+n;export const readCircleLink=async key=>({privyUserId:key.split(':')[0],chain:key.split(':')[1],circleWalletId:'verified',circleWalletAddress:fixture.wallet?(key.endsWith(':solana')?'11111111111111111111111111111111':fixture.wallet):null})`,
'kyc-level.js':`export const readPocketKycLevel=async()=>({basic:true});export const requirePocketBasicKyc=async()=>{if(!fixture.kyc)throw Object.assign(Error('Basic verification required'),{status:403})}`,
'payment-security.js':`export const consumePocketPaymentApproval=async()=>{const result=fixture.approval;fixture.approval=false;return result}`,
'pos-retirement.js':`export const retirePosQr=async()=>0;export const readPosRetirements=async()=>({});export const isPosRetired=async()=>false`,
'xpay.js':`export const ownedStockSetupKeys=async()=>({});export const ownedStockSetupKey=async()=>undefined;export const listPocketUnifiedXPayStockPayments=async()=>[];export const listPocketXPayStockDestinations=async()=>[]`,
'bsc-wallet.js':`export const readBscWallet=async()=>fixture.wallet?{address:fixture.wallet,id:'embedded'}:null`,
'developer-projects.js':`export const dispatchDeveloperWebhook=async()=>{throw Error('XPay must not dispatch developer webhooks')};export const resolveDeveloperApiKeyPolicy=async()=>null;export const prepareDeveloperNairaCheckout=async()=>{throw Error("Unexpected bank checkout")};export const resolveBscCheckoutProjectEnabled=async()=>false;export const resolveStockCheckoutProjectEnabled=async()=>false`,
'checkout-selection.js':`export const isCheckoutSelection=()=>false;export const createCheckoutSelectionHandler=()=>async()=>{throw Error('Unexpected selection')}` ,
'hosted-settlement-refresh.js':`export const createHostedSettlementRefresh=()=>async()=>{}`,
'developer-activity-store.js':`export const mutateWithDeveloperActivity=async(kind,k,fn)=>{const next=await fn(structuredClone(fixture.stores.get(k)));fixture.stores.set(k,next);return structuredClone(next)}`,
'payment-execution-intents.js':`export const paymentExecutionRepository={create:async x=>{const id=x.idempotencyKey;let intent=fixture.intents.get(id);if(!intent){intent={...x,id,state:'prepared'};fixture.intents.set(id,intent)}return {intent}},update:async x=>{const i=fixture.intents.get(x.intentId);Object.assign(i,x);return i}}`,
'checkout-pricing.js':`export const validateCheckoutCurrency=()=>undefined;export const quoteCheckoutPricing=async()=>{throw Error('Unexpected fiat conversion')}`,
'xstocks-notifications-store.js':`export const stockNoticeClient={getChainId:async()=>196};export const stockNoticeAsset=async address=>({address,symbol:fixture.tokens.find(t=>t.address.toLowerCase()===address.toLowerCase()).symbol,decimals:fixture.tokens.find(t=>t.address.toLowerCase()===address.toLowerCase()).decimals})`,
'xstocks-prices.js':`export const readStockMarketPrices=async addresses=>Object.fromEntries(addresses.map(a=>[a,{usd:1}]))`,
'bsc-runtime.js':`export const createBscRuntime=()=>({chainId:async()=>56,rpc:async()=> '0x12',readPrices:async()=>({USDC:{scaled8:100000000n},USDT:{scaled8:100000000n}})})`
}
await build({stdin:{contents:`export {createNgPosMerchant} from './api/ng-pos';export {checkCheckoutWalletAllowance} from './api/checkout-wallet-allowance';export {readVerifiedHostedCheckoutRecord,markHostedCheckoutPaid} from './api/hosted-checkouts';export {default as handler} from './api/pocket/unified-xpay';export {assertStockCheckoutPayable,readStockCheckout,settleStockCheckout} from './api/hosted-stock-checkouts';export {assertBscCheckoutPayable,readBscCheckout,settleBscCheckout} from './api/hosted-bsc-checkouts';export {readDeveloperReceiptSettings} from './api/developer-receipt-settings';export {checkoutStablecoins} from './src/lib/checkoutStablecoins'`,resolveDir:process.cwd(),loader:'ts'},outfile:'.codex-temp/xpay-real-usdc-fixture.mjs',bundle:true,format:'esm',platform:'node',packages:'external',plugins:[{name:'provider-boundaries',setup(b){b.onResolve({filter:/.*/},a=>{const key=a.path==='@privy-io/server-auth'?a.path:a.path.split('/').pop();return mocks[key]?{path:key,namespace:'fixture'}:undefined});b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:mocks[a.path]}))}}]})
const m=await import('../.codex-temp/xpay-real-usdc-fixture.mjs');fixture.tokens=m.checkoutStablecoins('xlayer')
const call=async(body,expected=200,get=false)=>{let status=200,result;await m.handler({method:get?'GET':'POST',query:body,body,headers:{authorization:'Bearer fixture'}},{setHeader(){},status(s){status=s;return this},json(x){result=x;return this},sendStatus(s){status=s}});assert.equal(status,expected,JSON.stringify(result));return result}
let terminal=(await call({action:'create',name:'Fixture QR',key:'fixture-creation-00000001'})).checkout
const setup=(await call({action:'begin-setup',id:terminal.id,kind:'stablecoins'})).key
const untrusted={display_name:'Fixture QR',payout_preference:'KEEP_CRYPTO',supported_networks:['base'],circle_smart_wallet_address:wallet,network_wallets:{base:wallet}}
await assert.rejects(m.createNgPosMerchant({headers:{authorization:'Bearer fixture','idempotency-key':setup}},untrusted),/inside XPay/)
fixture.owner='intruder';await assert.rejects(m.createNgPosMerchant({headers:{authorization:'Bearer fixture','idempotency-key':setup}},untrusted,{base:wallet}),/inside XPay/);fixture.owner='merchant'
const config=async(asset,networks,expected=200,approve=true)=>{fixture.approval=approve;const r=await call({action:'configure-coin',id:terminal.id,version:terminal.version||0,asset,networks},expected);if(r.checkout)terminal=r.checkout;return r}
await config('USDT',['xlayer'],403,false);assert.equal(terminal.destinations.length,0)
await config('USDe',['bsc'],400);await config('USDT',['arc'],400)
await config('USDT',['xlayer']);await config('USDe',['xlayer']);await config('USDC',['base','arc','arbitrum','solana','ethereum','polygon','xlayer','bsc']);await config('USDG',['xlayer']);await config('USDT',['xlayer','bsc'])
assert.equal(terminal.destinations.length,3);assert.deepEqual(terminal.destinations.find(d=>d.adapter==='xlayer').assets,['USDC','USDG','USDT','USDe'].sort());assert.deepEqual(terminal.destinations.find(d=>d.adapter==='bsc').assets,['USDC','USDT'])
assert.deepEqual(fixture.stores.get('pocket:unified-xpay:v1').checkouts[0].setupKeys,[{key:setup,kind:'stablecoins'}]);const mine=await call({action:'mine'});assert.deepEqual(mine.hostedNetworks,['xlayer','bsc','base','arbitrum','solana','ethereum','polygon']);assert.equal(mine.standaloneIds.length,0)
const publicTerminal=(await call({id:terminal.id},200,true)).checkout;assert(!JSON.stringify(publicTerminal).includes(wallet));assert.equal(publicTerminal.acceptance.routes.length,12)
const x=terminal.destinations.find(d=>d.adapter==='xlayer'),b=terminal.destinations.find(d=>d.adapter==='bsc')
const request={action:'prepare-hosted',id:terminal.id,destinationId:x.id,revision:x.revision,asset:'USDe',amount:'2.5',key:'fixture-payment-00000001'}
await call(request,403);fixture.owner='payer';fixture.kyc=false;await call(request,403);fixture.kyc=true
const child=await call(request);assert(/^chkx_/.test(child.checkoutId));assert.equal((await call(request)).checkoutId,child.checkoutId);await call({...request,amount:'3'},409);await call({...request,destinationId:b.id,revision:b.revision,asset:'USDC'},409);await call({...request,revision:'tampered',key:'fixture-payment-00000002'},409)
const circleDestination=terminal.destinations.find(d=>d.kind==='stablecoins'&&!d.adapter)
for(const network of circleDestination.networks){
 const prepared=await call({action:'prepare-hosted',id:terminal.id,destinationId:circleDestination.id,revision:circleDestination.revision,network,asset:'USDC',amount:'2.5',key:'fixture-legacy-'+network+'-000001'})
 const record=await m.readVerifiedHostedCheckoutRecord(prepared.checkoutId)
 assert.equal(record.network,network);assert.equal(record.asset||'USDC','USDC');assert.equal(Date.parse(record.expiresAt)-Date.parse(record.createdAt),900000)
 assert.match(record.returnUrl,/^https:\/\/app\.hashpaylink\.com\/xpay\/checkout\//)
}
for(const asset of ['USDC','USDT','USDG']){const other=await call({...request,asset,key:'fixture-xlayer-'+asset+'-000001'});assert.equal((await m.readStockCheckout(other.checkoutId)).asset,asset)}
const stock=await m.readStockCheckout(child.checkoutId);assert.equal(stock.recipient,wallet);assert.equal(stock.ownerId,'merchant');assert.equal(stock.token.decimals,18);await m.assertStockCheckoutPayable(stock)
const bchild=await call({...request,destinationId:b.id,revision:b.revision,asset:'USDC',key:'fixture-payment-00000003',recipient:payer});const bc=await m.readBscCheckout(bchild.checkoutId);assert.equal(bc.recipient,wallet);assert.equal(bc.token.decimals,18);await m.assertBscCheckoutPayable(bc)
fixture.owner='intruder';await call({action:'configure-coin',id:terminal.id,version:terminal.version,asset:'USDC',networks:['bsc']},404);fixture.owner='merchant';await config('USDe',[]);await assert.rejects(m.assertStockCheckoutPayable(stock),/changed/);await assert.rejects(m.assertBscCheckoutPayable(bc),/changed/)
const at=new Date(Date.now()).toISOString();await m.settleStockCheckout({id:stock.id,token:stock.token.address,units:'2500000000000000000',recipient:wallet,payer,hash:'0x'+'a'.repeat(64),confirmedAt:at,paymentId:'fixture-receipt-xlayer'});await m.settleBscCheckout({id:bc.id,token:bc.token.address,units:'2500000000000000000',recipient:wallet,payer,hash:'0x'+'b'.repeat(64),confirmedAt:at,paymentId:'fixture-receipt-bsc'})
assert.equal((await call({action:'history',id:terminal.id})).payments.length,2);assert((await m.readDeveloperReceiptSettings(stock.partnerId)).enabled);assert.equal(Object.keys(fixture.stores.get('hashpaylink:hosted-stock-checkouts:v1').outbox).length,0)
fixture.owner='intruder';await call({action:'history',id:terminal.id},404)

fixture.owner='merchant';const networks=['base','arbitrum','solana','ethereum','polygon'];await config('USDT',['xlayer','bsc',...networks]);assert.equal(terminal.destinations.length,8)
const signed=[];fixture.owner='payer'
for(const network of networks){const d=terminal.destinations.find(d=>d.adapter===network);assert.deepEqual(d.assets,['USDT']);const input={action:'prepare-hosted',id:terminal.id,destinationId:d.id,revision:d.revision,asset:'USDT',amount:'2.5',key:'fixture-usdt-'+network+'-00001'};const result=await call(input);assert.match(result.checkoutId,/^chk_/);assert.equal((await call(input)).checkoutId,result.checkoutId);await call({...input,amount:'3'},409);const record=await m.readVerifiedHostedCheckoutRecord(result.checkoutId);assert.equal(record.asset,'USDT');assert.equal(record.network,network);assert.equal(record.recipient,network==='solana'?'11111111111111111111111111111111':wallet);assert.equal(record.feePayer,'merchant');const spend={id:record.id,network,asset:'USDT',amount:'2.5',recipient:record.recipient,payer:network==='solana'?'So11111111111111111111111111111111111111112':payer};await assert.rejects(m.checkCheckoutWalletAllowance('merchant',spend),/own QR/);await m.checkCheckoutWalletAllowance('payer',spend);signed.push(record)}
fixture.owner='merchant';await config('USDT',['xlayer','bsc']);for(const record of signed){await assert.rejects(m.readVerifiedHostedCheckoutRecord(record.id),/changed/);assert(await m.readVerifiedHostedCheckoutRecord(record.id,{allowExpiredForReconciliation:true}));await m.markHostedCheckoutPaid({id:record.id,network:record.network,amount:'2.5',payer:record.network==='solana'?'So11111111111111111111111111111111111111112':payer,txHash:record.network==='solana'?'2'.repeat(88):'0x'+String(networks.indexOf(record.network)+1).repeat(64),confirmedAt:new Date().toISOString(),referenceType:record.network==='solana'?'solana_signature':'evm_tx_hash',fees:{payer:'merchant',platformFee:'0.00625',networkFee:'0.01',netAmount:'2.48375'}});assert((await m.readDeveloperReceiptSettings(record.partnerId)).enabled)}
const history=(await call({action:'history',id:terminal.id})).payments;assert.equal(history.length,7);assert.equal(history.filter(r=>r.asset==='USDT'&&r.amount==='2.48375').length,5)
assert.equal((fixture.stores.get('hashpaylink:hosted-checkouts:v2').outbox||[]).length,0)

fixture.owner='merchant';const beforeCelo=structuredClone(terminal.acceptance.routes)
await config('cNGN',['base'],400)
await config('cNGN',['celo'])
const afterSave=await call({action:'mine'})
const reopened=afterSave.checkouts.find(c=>c.id===terminal.id)
const received=reopened.destinations.find(d=>d.adapter==='celo')
assert.deepEqual(received.assets,['cNGN'])
assert.equal(received.currency,'NGN')
assert(reopened.acceptance.routes.some(r=>r.destinationId===received.id&&r.network==='celo'&&r.asset==='cNGN'))
assert.deepEqual(reopened.acceptance.routes.filter(r=>r.network!=='celo'),beforeCelo)
assert(!afterSave.hostedNetworks.includes('celo'))
assert(!(await call({id:terminal.id},200,true)).checkout.destinations.some(d=>d.adapter==='celo'))
await config('cNGN',[])
assert.deepEqual(terminal.acceptance.routes,beforeCelo)
const version=terminal.version;const oldWallet=fixture.wallet;fixture.wallet=null;await config('USDT',['bsc'],409);assert.equal(terminal.version,version);fixture.wallet=oldWallet
process.env.HASHPAYLINK_XPAY_HOSTED_ENABLED='false';await config('USDT',['bsc'],409);assert.equal(terminal.version,version)
console.log('PASS real USDC receiving helper plus XPay hosted adapters: PIN/ownership, four coins, exact recipient/precision, signed children across all seven USDT networks, self-payment rejection, immutable attempts, stale configurations, recovery settlement, private history, receipt eligibility and rollout gating. Provider/signing boundaries mocked; no live payment.')
