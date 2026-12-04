import {confirmedCeloFailure,type CeloDispatchRef} from './checkout-celo-outcome.js'
import {celoPaymentRequest,submitCeloPayment} from './checkout-celo-payment.js'
import {consumePocketPaymentApproval} from './pocket/payment-security.js'
import {prepareCeloCheckoutGas} from './checkout-celo-gas.js'
import {parseXPayHostedPartner,assertXPayHostedRoute} from './pocket/xpay-hosted-destinations.js'
import {checkoutCeloPayer,readReviewedQuote,reviewCeloQuote} from './checkout-celo-quote.js'
import {getAddress,verifyTypedData,parseUnits} from 'viem'
import {readTextileCheckoutFill} from './textile-checkout-fill.js'
import {checkoutFillApproval,signedMerchantCredit} from './merchant-credit-approval.js'
import {verifyMerchantCngn} from './merchant-cngn-credit.js'
import {checkoutCashPayer,type CheckoutCashPayer} from './checkout-cash.js'
import {checkoutRailEnabled} from './checkout-rail-rollout.js'
import {requiresNgnPricing,validateCheckoutCurrency} from './checkout-pricing.js'
import {createHash,createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import type {Request,Response} from 'express'
import {hasRenderDurableStore,readDurableJson,mutateDurableJson} from './render-durable-store.js'
import {resolveDeveloperApiKeyPolicy,resolveCheckoutSelectionPolicy,type DeveloperCheckoutPolicy} from './developer-projects.js'
import {acceptedCheckoutAssets} from '../src/lib/checkoutAcceptance.js'
import {CHECKOUT_NETWORK_ORDER,checkoutStablecoins} from '../src/lib/checkoutStablecoins.js'

const KEY='hashpaylink:checkout-selections:v1'
export const isCheckoutSelection=(id:unknown):id is string=>typeof id==='string'&&/^chks_[a-f0-9]{24}$/.test(id)
type Option={network:string;asset:string;recipient:string;unavailableReason?:string}
type Selection={celoAttempt?:{owner:string;payer:string;rfqId:string;ref?:CeloDispatchRef;failed?:true};qrPayer?:string;celoFill?:Awaited<ReturnType<typeof readTextileCheckoutFill>>;claimedCredit?:{hash:string;payer:string;blockTimestamp:number};celoCredit?:{recipient:string;openedAt:number};cashAccount?:CheckoutCashPayer;settlementByMethod?:true;cashPayer?:CheckoutCashPayer;switchable?:true;routes?:Record<string,{checkoutId:string;checkoutUrl:string}>;selecting?:string;paymentLock?:string;preparing?:boolean;settlementMode?:'ngn';currency?:'NGN';defaultNetwork:string;id:string;projectId:string;amount:string;title:string;merchantName:string;brandImageUrl?:string;returnUrl:string;expiresAt:string;options:Option[];requestHash:string;choice?:Option;checkoutId?:string;checkoutUrl?:string;integrity:string}
type Store={sessions:Record<string,Selection>;keys:Record<string,string>}
type Child=(policy:DeveloperCheckoutPolicy,record:Selection,recoverOnly?:boolean)=>Promise<{checkoutId:string;checkoutUrl:string}>
async function lunchroomCeloPilot(projectId:string){
 const key=process.env.FOOD_DEMO_PROJECT_KEY
 if(!key)return false
 const project=await resolveDeveloperApiKeyPolicy({headers:{'x-api-key':key},method:'POST',originalUrl:'/api/v2/checkouts',body:{}} as Request)
 return project?.environment==='live'&&project.partnerId===projectId
}
const defaults={lunchroomCeloPilot,confirmedCeloFailure,celoPaymentRequest,submitCeloPayment,consumePocketPaymentApproval,prepareCeloCheckoutGas,checkoutCeloPayer,readReviewedQuote,reviewCeloQuote,readTextileCheckoutFill,verifyMerchantCngn,cashPayer:checkoutCashPayer,ready:hasRenderDurableStore,secret:()=>process.env.HOSTED_CHECKOUT_SIGNING_SECRET||'',now:Date.now,read:async()=>await readDurableJson<Store>(KEY)||{sessions:{},keys:{}},mutate:(fn:(s:Store)=>Store)=>mutateDurableJson<Store>(KEY,s=>fn(s||{sessions:{},keys:{}})),policy:resolveDeveloperApiKeyPolicy,currentPolicy:resolveCheckoutSelectionPolicy,enabled:(network:string,id:string)=>network!=='bsc'&&network!=='xlayer'||checkoutRailEnabled(network as 'bsc'|'xlayer',id)}
function sign(r:Selection,secret:string){return createHmac('sha256',secret).update(JSON.stringify([r.id,r.defaultNetwork,r.projectId,r.amount,r.title,r.merchantName,r.brandImageUrl||'',r.returnUrl,r.expiresAt,r.options.map(o=>[o.network,o.asset,o.recipient]),r.requestHash,r.choice?[r.choice.network,r.choice.asset,r.choice.recipient]:null,r.checkoutId||'',r.checkoutUrl||'',...(r.switchable?[true,Object.entries(r.routes||{}).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,route])=>[key,route.checkoutId,route.checkoutUrl]),r.selecting||'',r.paymentLock||'']:[]),...(r.currency?[r.currency]:[]),...(r.settlementMode?[r.settlementMode,r.options.map(o=>o.unavailableReason||''),!!r.preparing]:[]),...(r.cashPayer?['cash_balance',r.cashPayer.owner,r.cashPayer.address]:[]),...(r.settlementByMethod?['settlement_by_method_v1']:[]),...(r.cashAccount?['cash_account_v1',r.cashAccount.owner,r.cashAccount.address]:[]),...(r.celoCredit?['celo_credit_v1',r.celoCredit.recipient,r.celoCredit.openedAt]:[]),...(r.qrPayer?['xpay_celo_payer_v1',r.qrPayer]:[]),...(r.claimedCredit?['claimed_credit_v1',r.claimedCredit.hash,r.claimedCredit.payer,r.claimedCredit.blockTimestamp]:[]),...(r.celoAttempt?['celo_attempt_v1',r.celoAttempt.owner,r.celoAttempt.payer,r.celoAttempt.rfqId,r.paymentLock]:[]),...(r.celoAttempt?.ref?['celo_dispatch',r.celoAttempt.ref.walletId,r.celoAttempt.ref.transactionId||'',r.celoAttempt.ref.operation||'',r.celoAttempt.ref.transaction||'']:[]),...(r.celoAttempt?.failed?['celo_failed']:[]),...(r.celoFill?['textile_fill_v1',r.celoFill.rfqId,r.celoFill.swapHash,r.celoFill.debitUsdt]:[])])).digest('hex')}
function valid(r:Selection|undefined,secret:string):r is Selection{return !!r&&secret.length>=32&&/^[a-f0-9]{64}$/.test(r.integrity)&&timingSafeEqual(Buffer.from(r.integrity,'hex'),Buffer.from(sign(r,secret),'hex'))}
function options(p:DeveloperCheckoutPolicy,enabled:typeof defaults.enabled,settlementByMethod=false):Option[]{
 if(settlementByMethod)return options({...p,settlementMode:'usdc',paymentOptions:p.stablecoinPaymentOptions||[]},enabled)
 const list=p.settlementMode==='ngn' ? (p.payerOptions||p.paymentOptions.flatMap(o=>acceptedCheckoutAssets(o.network,p.acceptedAssets).map(asset=>({network:o.network,asset})))).map(o=>({...o,recipient:p.nairaSettlement!.refundAddress})) as Option[] : p.paymentOptions.flatMap(o=>acceptedCheckoutAssets(o.network,p.acceptedAssets).map(asset=>({...o,asset}))) as Option[]
 for(const network of ['xlayer','bsc'] as const){const config=network==='xlayer'?p.xlayerCheckout:p.bscCheckout;if(config&&(p.settlementMode==='ngn'||enabled(network,p.partnerId)))for(const token of checkoutStablecoins(network)){if(config.assets.includes(token.address.toLowerCase()))list.push({network,asset:token.symbol,recipient:config.recipient})}}
 if(p.settlementMode==='ngn')for(const o of list)if(o.network!=='base'||o.asset!=='USDC')o.unavailableReason='This asset cannot fund NGN settlement yet. Choose another payment option.'
 return list.filter(o=>p.settlementMode==='ngn'||!requiresNgnPricing(p)||['USDC','USDT'].includes(o.asset)).sort((a,b)=>CHECKOUT_NETWORK_ORDER.indexOf(a.network as any)-CHECKOUT_NETWORK_ORDER.indexOf(b.network as any))
}
// Called after the QR destination, ownership, acceptance revision and payer KYC have been checked.
export async function createCeloQrSelection(input:{partnerId:string;name:string;recipient:string;owner:string;amount:string;attempt:string},d=defaults){
 const qr=parseXPayHostedPartner(input.partnerId)
 if(!qr||!d.ready()||d.secret().length<32||!/^\d{1,12}(\.\d{1,2})?$/.test(input.amount)||Number(input.amount)<=0)throw Error('Invalid QR checkout.')
 const scope='qr-celo:'+input.attempt
 const requestHash=createHash('sha256').update(JSON.stringify([input.partnerId,input.owner,input.recipient,input.amount])).digest('hex')
 const store=await d.mutate(s=>{
  const old=s.sessions[s.keys[scope]]
  if(old){
   if(!valid(old,d.secret())||old.requestHash!==requestHash)throw Error('QR payment details changed.')
   if(Date.parse(old.expiresAt)<=d.now())throw Error('Payment expired. Scan the QR again.')
   return s
  }
  if(Object.keys(s.sessions).length>=20000)throw Error('Checkout capacity reached.')
  const openedAt=d.now(),id='chks_'+randomUUID().replace(/-/g,'').slice(0,24)
  const r:Selection={id,qrPayer:input.owner,projectId:input.partnerId,amount:input.amount,currency:'NGN',merchantName:input.name,title:'QR payment',returnUrl:'https://app.hashpaylink.com/xpay/checkout/'+qr.terminalId,defaultNetwork:'celo',options:[],expiresAt:new Date(openedAt+900000).toISOString(),celoCredit:{recipient:input.recipient,openedAt},requestHash,integrity:''}
  r.integrity=sign(r,d.secret());s.sessions[id]=r;s.keys[scope]=id;return s
 })
 const r=store.sessions[store.keys[scope]]
 return {checkoutId:r.id,checkoutUrl:'/pay/c/'+r.id,expiresAt:r.expiresAt,merchantName:r.merchantName,amount:r.amount}
}
export async function readCeloQrCredits(owner:string,destinations:ReadonlyArray<{owner:string;terminalId:string;id:string;recipient:string}>,d=defaults){
 if(!destinations.length)return []
 return Object.values((await d.read()).sessions).flatMap(r=>{
  if(!r.qrPayer||!r.celoFill||!r.claimedCredit||!valid(r,d.secret()))return []
  const qr=parseXPayHostedPartner(r.projectId)
  if(!qr||!destinations.some(x=>x.owner===owner&&x.terminalId===qr.terminalId&&x.id===qr.destinationId&&x.recipient.toLowerCase()===r.celoCredit?.recipient.toLowerCase()))return []
  return [{merchantName:r.merchantName,id:r.id,rail:'stablecoins' as const,amount:r.amount,asset:'cNGN',state:'successful' as const,createdAt:r.claimedCredit.blockTimestamp*1000,hash:r.claimedCredit.hash,network:'celo'}]
 })
}

function publicRecord(r:Selection){return {ok:true,settlementMode:r.celoFill?'cngn':r.settlementByMethod&&!r.cashPayer?'usdc':r.settlementMode||'usdc',...(r.settlementByMethod?{settlementByMethod:true}:{}),checkoutId:r.id,checkoutUrl:'/pay/c/'+r.id,returnUrl:r.returnUrl,checkout:{id:r.id,selectionCheckout:true,...(r.celoAttempt?{resumeCeloPayment:true}:{}),...(r.celoCredit&&!r.checkoutId&&(!r.paymentLock||r.celoAttempt&&!r.celoFill)&&!r.selecting&&!r.preparing?{celoPriceReview:true}:{}),paymentMethods:[...(r.options.length?['stablecoins']:[]),...(r.settlementMode==='ngn'&&r.currency==='NGN'?['cash_balance']:[])],paymentMethod:r.cashPayer?'cash_balance':'stablecoins',currency:r.currency,defaultNetwork:r.defaultNetwork,amount:r.amount,merchantName:r.merchantName,brandImageUrl:r.brandImageUrl,title:r.title,expiresAt:r.expiresAt,status:r.celoFill?'paid':r.celoAttempt?.failed?'failed':r.claimedCredit||r.celoAttempt?'processing':'pending',settlementMode:r.celoFill?'cngn':r.settlementByMethod&&!r.cashPayer?'usdc':r.settlementMode||'usdc',options:r.options.map(({network,asset,unavailableReason})=>({network,asset,...(unavailableReason?{unavailableReason}:{})})),selected:r.choice?{network:r.choice.network,asset:r.choice.asset}:undefined,canChange:!!r.switchable&&!r.paymentLock&&(!r.cashPayer||!!r.settlementByMethod),preparingOption:r.selecting?r.options.find(o=>o.network+':'+o.asset===r.selecting)&&{network:r.selecting.split(':')[0],asset:r.selecting.split(':')[1]}:undefined,selectedCheckoutId:r.checkoutId},...(r.checkoutUrl?{selectedCheckoutUrl:r.checkoutUrl,selectedCheckoutId:r.checkoutId}:{})}}
function containsChild(r:Selection,id:string){return r.checkoutId===id||Object.values(r.routes||{}).some(route=>route.checkoutId===id)}
export async function checkoutSelectionForChild(childId:string){if(!defaults.ready())return undefined;return Object.values((await defaults.read()).sessions).find(r=>containsChild(r,childId)&&valid(r,defaults.secret()))?.id}
export async function checkoutSelectionNavigation(childId:string,d=defaults){
 if(!d.ready())return null
 const r=Object.values((await d.read()).sessions).find(r=>containsChild(r,childId)&&valid(r,d.secret()))
 return r?.switchable?{id:r.id,canChange:!r.paymentLock&&(!r.cashPayer||!!r.settlementByMethod)&&Date.parse(r.expiresAt)>d.now()}:null
}
/** Shared atomic route lock, acquired before any provider signing/broadcast. Never
 * release on a timeout: the provider may already have accepted the payment. */
export async function claimCheckoutSelectionPayment(childId:string|undefined,d=defaults){
 if(!childId||!/^chk(?:b|x)?_/.test(childId)||!d.ready())return
 const candidate=Object.values((await d.read()).sessions).find(r=>containsChild(r,childId)&&valid(r,d.secret()))
 if(!candidate?.switchable)return
 await d.mutate(s=>{
  const r=s.sessions[candidate.id]
  if(!valid(r,d.secret())||r.checkoutId!==childId||r.selecting||(r.paymentLock&&r.paymentLock!==childId)||Date.parse(r.expiresAt)<=d.now())throw Error('Payment option changed. Reopen checkout to continue.')
  r.paymentLock=childId;r.integrity=sign(r,d.secret());return s
 })
}

function businessVerificationBlocksOrder(error:unknown){
 return error instanceof Error&&/\bcomplete or resubmit KYB verification to create orders\b/i.test(error.message)
}

export function createCheckoutSelectionHandler(child:Child,overrides:Partial<typeof defaults>={}){
 const d={...defaults,...overrides}
 async function reconcile(r:Selection){
  const attempt=r.celoAttempt!,id=r.id
  if(attempt.failed)return 'failed'
     const reviewed=await d.readReviewedQuote(attempt.rfqId)
     if(!reviewed||!r.celoCredit)throw Error('Payment details are unavailable.')
     try{
      const fill=await d.readTextileCheckoutFill({rfqId:attempt.rfqId,payer:attempt.payer,amount:r.amount,openedAt:r.celoCredit.openedAt,expiresAt:r.expiresAt,claim:reviewed.claimToken})
      if(fill.debitUsdt!==reviewed.review.debitUsdt)throw Error()
      const credit=await d.verifyMerchantCngn({payer:attempt.payer,merchant:r.celoCredit.recipient,amount:r.amount,hash:fill.swapHash as `0x${string}`})
      if(credit.blockTimestamp<Math.floor(r.celoCredit.openedAt/1000)||credit.blockTimestamp>Math.floor(Date.parse(r.expiresAt)/1000))throw Error()
      await d.mutate(s=>{
       const current=s.sessions[id]
       if(!valid(current,d.secret())||current.celoAttempt?.rfqId!==attempt.rfqId||current.celoAttempt.owner!==attempt.owner)throw Error()
       if(Object.values(s.sessions).some(other=>other.id!==id&&(other.claimedCredit?.hash===fill.swapHash||other.celoFill?.rfqId===attempt.rfqId||other.celoFill?.swapHash===fill.swapHash)))throw Error()
       current.celoFill=fill;current.claimedCredit={hash:fill.swapHash,payer:attempt.payer,blockTimestamp:credit.blockTimestamp};current.integrity=sign(current,d.secret());return s
      })
      return 'paid'
     }catch{
      if(attempt.ref&&await d.confirmedCeloFailure(attempt.ref,attempt.payer).catch(()=>false)){
       const saved=await d.mutate(s=>{
        const current=s.sessions[id]
        if(!valid(current,d.secret())||current.celoAttempt?.rfqId!==attempt.rfqId)throw Error('Checkout changed.')
        if(!current.celoFill){current.celoAttempt.failed=true;current.integrity=sign(current,d.secret())}
        return s
       })
       return saved.sessions[id].celoFill?'paid':'failed'
      }
      return d.now()>=Date.parse(r.expiresAt)?'delayed':'processing'
     }
 }
 return async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','no-store')
  try{
   if(!d.ready()||d.secret().length<32)return res.status(503).json({ok:false,error:'Checkout is unavailable.'})
   const id=String(req.query.id||'')
   if(isCheckoutSelection(id)){
    let r=(await d.read()).sessions[id]
    if(!valid(r,d.secret()))return res.status(404).json({ok:false,error:'Checkout not found.'})
    if(req.method==='GET'){
     if(req.query.purpose==='status'){const p=await d.policy(req);if(p?.partnerId!==r.projectId)return res.status(401).json({ok:false,error:'Valid project credentials required.'})}
     if(req.query.purpose==='status'&&r.celoAttempt&&!r.celoFill){
      await reconcile(r)
      r=(await d.read()).sessions[id]
      if(!valid(r,d.secret()))throw Error('Checkout could not be verified.')
     }
     if(req.query.purpose==='status'&&r.celoFill&&r.claimedCredit)return res.json({...publicRecord(r),checkoutId:r.id,status:'paid',settlementMode:'cngn',network:'celo',asset:'USDT',payment:{network:'celo',amount:r.celoFill.debitUsdt,txHash:r.celoFill.swapHash},merchantCredit:{asset:'cNGN',amount:r.amount,txHash:r.claimedCredit.hash},pricing:{currency:r.currency,amount:r.amount,paymentAsset:'USDT',paymentAmount:r.celoFill.debitUsdt}})
     if(req.query.purpose==='status')return res.json({...publicRecord(r),status:r.celoFill?'paid':r.celoAttempt?.failed?'failed':r.claimedCredit||r.celoAttempt?'processing':!r.checkoutId&&Date.parse(r.expiresAt)<=d.now()?'expired':'pending'})
     if(!r.celoAttempt&&!r.claimedCredit&&!r.checkoutId&&Date.parse(r.expiresAt)<=d.now())return res.status(410).json({ok:false,error:'Checkout expired.',returnUrl:r.returnUrl,merchantName:r.merchantName,brandImageUrl:r.brandImageUrl})
     return res.json(publicRecord(r))
    }
    if(req.method==='POST'&&req.query.action==='status-celo-payment'){
     const identity=await d.checkoutCeloPayer(req),attempt=r.celoAttempt
     if(!attempt)return res.json({ok:true,status:'ready'})
     if(attempt.owner!==identity.owner||attempt.payer!==identity.address.toLowerCase())throw Error('Continue with the Pocket account that paid.')
     if(r.celoFill)return res.json({ok:true,status:'paid'})
     return res.json({ok:true,status:await reconcile(r)})
    }
    if(req.method==='POST'&&(req.query.action==='review-celo-payment'||req.query.action==='estimate-celo-payment'||req.query.action==='authorize-celo-payment'||req.query.action==='send-celo-payment')){
     const open=(s:Selection)=>s.currency==='NGN'&&s.celoCredit&&!s.checkoutId&&!s.selecting&&!s.preparing&&!s.paymentLock&&Date.parse(s.expiresAt)>d.now()
     if(!open(r))throw Error('This checkout is no longer available for a Celo payment.')
     const payer=await d.checkoutCeloPayer(req)
     if(r.qrPayer){
      if(r.qrPayer!==payer.owner)throw Error('Continue with the Pocket account that scanned this QR.')
      await assertXPayHostedRoute(r.projectId,'celo',r.celoCredit!.recipient,'cNGN')
     }else{
     const policy=await d.currentPolicy(r.projectId)
     if(!await d.lunchroomCeloPilot(r.projectId)||policy?.environment!=='live'||policy.checkoutMode!=='human'||!policy.capabilities.includes('hosted_checkout')||policy.celoCheckout?.recipient.toLowerCase()!==r.celoCredit!.recipient.toLowerCase())throw Error('This merchant is no longer accepting Celo payments.')
     }
     if(payer.address.toLowerCase()===r.celoCredit!.recipient.toLowerCase())return res.status(409).json({ok:false,code:'merchant_is_payer',error:'This is the merchant?s receiving wallet. Use a different Pocket account to pay.'})
     if(r.cashAccount&&r.cashAccount.owner!==payer.owner)throw Error('Continue with the Pocket account selected for this order.')
     try{
      if(req.query.action==='authorize-celo-payment'||req.query.action==='send-celo-payment'){
       const rfqId=String(req.body?.rfqId||''),order={id,amount:r.amount,recipient:r.celoCredit!.recipient,expiresAt:r.expiresAt}
       const request=await d.celoPaymentRequest(order,payer,rfqId)
       if(req.query.action==='authorize-celo-payment')return res.json({ok:true,request})
       const signature=req.body?.signature
       if(typeof signature!=='string'||!signature.length||signature.length>2048||/[\r\n]/.test(signature))throw Error('Wallet approval is required.')
       const fee=await d.prepareCeloCheckoutGas(order,payer.address,rfqId)
       if(!fee.gasCovered||!/^\d+(\.\d{1,18})?$/.test(req.body?.fee)||parseUnits(fee.networkFeeCelo,18)>parseUnits(req.body.fee,18))throw Error('The network fee changed. Review the payment again.')
       if(!await d.consumePocketPaymentApproval(req.body?.approval,payer.owner))throw Error('Confirm with your Pocket PIN.')
       await d.mutate(s=>{
        const current=s.sessions[id]
        if(!valid(current,d.secret())||!open(current)||current.claimedCredit||current.cashAccount&&current.cashAccount.owner!==payer.owner||Number(request.headers['privy-request-expiry'])<=d.now()+2000)throw Error('Review the payment again.')
        current.celoAttempt={owner:payer.owner,payer:payer.address.toLowerCase(),rfqId};current.paymentLock='celo-attempt:'+rfqId;current.integrity=sign(current,d.secret());return s
       })
       const outcome=await d.submitCeloPayment(request,signature).catch(()=>undefined)
       if(outcome==='rejected'){
        await d.mutate(s=>{const current=s.sessions[id];if(valid(current,d.secret())&&current.celoAttempt?.rfqId===rfqId&&!current.celoFill){delete current.celoAttempt;delete current.paymentLock;current.integrity=sign(current,d.secret())}return s})
        throw Error('Wallet approval was declined.')
       }
       if(outcome){
        await d.mutate(s=>{const current=s.sessions[id];if(valid(current,d.secret())&&current.celoAttempt?.rfqId===rfqId){current.celoAttempt.ref=outcome;current.integrity=sign(current,d.secret())}return s})
       }
       return res.json({ok:true,status:'processing'})
      }
      if(req.query.action==='estimate-celo-payment'){
       const fee=await d.prepareCeloCheckoutGas({id,amount:r.amount,recipient:r.celoCredit!.recipient,expiresAt:r.expiresAt},payer.address,String(req.body?.rfqId||'')).catch(()=>{throw Error('Could not check the network fee. Review the payment again.')})
       const current=(await d.read()).sessions[id]
       if(!valid(current,d.secret())||!open(current)||(current.cashAccount&&current.cashAccount.owner!==payer.owner))throw Error('Checkout changed.')
       return res.json({ok:true,fee})
      }
      const review=await d.reviewCeloQuote({orderId:r.id,amount:r.amount,payer:payer.address,expiresAt:r.expiresAt,proof:req.body?.takerProof})
      const current=(await d.read()).sessions[id]
      if(!valid(current,d.secret())||!open(current)||(current.cashAccount&&current.cashAccount.owner!==payer.owner))throw Error('Checkout changed. Reopen the payment.')
      return res.json({ok:true,review})
     }catch(error){
      if((error as {code?:string}).code==='wallet_proof_required')return res.status(409).json({ok:false,code:'wallet_proof_required',error:'Confirm your Celo wallet to continue.'})
      throw error
     }
    }
    if(req.method==='POST'&&req.query.action==='complete-celo-payment'){
     const {payer,hash,rfqId,signature}=req.body||{}
     if(r.qrPayer){
      const identity=await d.checkoutCeloPayer(req)
      if(identity.owner!==r.qrPayer||identity.address.toLowerCase()!==String(payer).toLowerCase())return res.status(403).json({ok:false,error:'Continue with the Pocket account that scanned this QR.'})
     }else{
      const project=await d.policy(req)
      if(project?.environment!=='live'||project.partnerId!==r.projectId)return res.status(403).json({ok:false,error:'Merchant credentials required.'})
     }
     if(!r.celoCredit||r.currency!=='NGN'||typeof payer!=='string'||!/^0x[0-9a-f]{40}$/i.test(payer)||typeof hash!=='string'||!/^0x[0-9a-f]{64}$/i.test(hash)||typeof signature!=='string'||!/^0x[a-f0-9]{130}$/i.test(signature))throw Error('Invalid payment confirmation.')
     const transferHash=hash.toLowerCase() as `0x${string}`
     const sameCredit=(record:Selection)=>record.claimedCredit?.hash===transferHash&&record.claimedCredit.payer===payer.toLowerCase()
     const available=(record:Selection)=>!record.checkoutId&&!record.selecting&&!record.preparing&&(!record.paymentLock||sameCredit(record))
     if(r.celoFill&&sameCredit(r)&&r.celoFill.rfqId===rfqId)return res.json({ok:true,status:'paid'})
     if(!available(r)||r.celoFill)throw Error('Another payment is already linked to this checkout.')
     let fill:Awaited<ReturnType<typeof readTextileCheckoutFill>>,credit:Awaited<ReturnType<typeof verifyMerchantCngn>>
     try{
      const reviewed=await d.readReviewedQuote(rfqId)
      if(!reviewed||reviewed.review.orderId!==id||reviewed.review.payer.toLowerCase()!==payer.toLowerCase()||reviewed.review.merchantCngn!==r.amount)throw Error()
      fill=await d.readTextileCheckoutFill({rfqId,payer,amount:r.amount,openedAt:r.celoCredit.openedAt,expiresAt:r.expiresAt,claim:reviewed.claimToken})
      if(fill.debitUsdt!==reviewed.review.debitUsdt)throw Error()
      if(!await verifyTypedData({...checkoutFillApproval(r,r.celoCredit.recipient,transferHash,fill),address:getAddress(payer),signature:signature as `0x${string}`}))throw Error()
      credit=await d.verifyMerchantCngn({payer,merchant:r.celoCredit.recipient,amount:r.amount,hash:transferHash})
     }catch{return res.status(409).json({ok:false,error:'Could not confirm the conversion and merchant payment.'})}
     if(credit.blockTimestamp<Math.floor(r.celoCredit.openedAt/1000)||credit.blockTimestamp>Math.floor(Date.parse(r.expiresAt)/1000))throw Error('Transfer falls outside this checkout.')
     await d.mutate(s=>{
      const current=s.sessions[id]
      if(!valid(current,d.secret())||!available(current))throw Error('Checkout changed.')
      if(current.celoFill){
       if(sameCredit(current)&&current.celoFill.rfqId===fill.rfqId&&current.celoFill.swapHash===fill.swapHash)return s
       throw Error('Checkout already paid.')
      }
      if(Object.values(s.sessions).some(other=>other.id!==id&&(other.claimedCredit?.hash===transferHash||other.celoFill?.swapHash===fill.swapHash||other.celoFill?.rfqId===fill.rfqId)))throw Error('Payment already belongs to another checkout.')
      current.claimedCredit={hash:transferHash,payer:payer.toLowerCase(),blockTimestamp:credit.blockTimestamp}
      current.celoFill=fill;current.paymentLock='celo:'+transferHash;current.integrity=sign(current,d.secret())
      return s
     })
     return res.json({ok:true,status:'paid'})
    }
    if(req.method==='POST'&&(req.query.action==='check-celo-credit'||req.query.action==='claim-celo-credit')){
     const project=await d.policy(req)
     if(project?.environment!=='live'||project.partnerId!==r.projectId)return res.status(403).json({ok:false,error:'Merchant credentials required.'})
     if(!r.celoCredit||r.currency!=='NGN')throw Error('This checkout has no saved Celo receiving wallet.')
     const {payer,hash}=req.body||{}
     if(typeof payer!=='string'||!/^0x[a-f0-9]{40}$/i.test(payer)||typeof hash!=='string'||!/^0x[a-f0-9]{64}$/i.test(hash))throw Error('Provide the payer wallet and Celo transfer hash.')
     const claim=req.query.action==='claim-celo-credit'
     const transferHash=hash.toLowerCase() as `0x${string}`
     if(claim){
      if(!await signedMerchantCredit(r,r.celoCredit.recipient,payer,transferHash,req.body.signature))throw Error('Payer approval does not match this order and transfer.')
      if(r.claimedCredit?.hash===transferHash&&r.claimedCredit.payer===payer.toLowerCase())return res.json({ok:true,claimed:true,checkoutId:id,hash:transferHash})
      if(r.paymentLock||r.checkoutId||r.selecting||r.preparing)throw Error('This checkout already has a payment in progress.')
     }
     let credit
     try{
      credit=await d.verifyMerchantCngn({payer,hash:hash as `0x${string}`,merchant:r.celoCredit.recipient,amount:r.amount})
     }catch{return res.status(409).json({ok:false,error:'Merchant credit could not be verified.'})}
     const second=credit.blockTimestamp
     if(second<Math.floor(r.celoCredit.openedAt/1000)||second>Math.floor(Date.parse(r.expiresAt)/1000))throw Error('Transfer falls outside this checkout.')
     if(claim){
      await d.mutate(s=>{
       const current=s.sessions[id]
       if(!valid(current,d.secret())||current.celoCredit?.recipient!==r.celoCredit?.recipient||current.amount!==r.amount)throw Error('Checkout changed.')
       if(current.claimedCredit?.hash===transferHash&&current.claimedCredit.payer===payer.toLowerCase())return s
       if(current.paymentLock||current.checkoutId||current.selecting||current.preparing)throw Error('This checkout already has a payment in progress.')
       if(Object.values(s.sessions).some(other=>other.claimedCredit?.hash===transferHash))throw Error('Transfer already belongs to another order.')
       current.claimedCredit={hash:transferHash,payer:payer.toLowerCase(),blockTimestamp:second}
       current.paymentLock='celo:'+transferHash
       current.integrity=sign(current,d.secret())
       return s
      })
      return res.json({ok:true,claimed:true,checkoutId:id,hash:transferHash})
     }
     return res.json({ok:true,credit,merchant:r.celoCredit.recipient})
    }
    if(req.method!=='POST'||req.query.action!=='select-payment')return res.sendStatus(405)
    if(r.claimedCredit)throw Error('Payment has already been received for this checkout.')
    const p=await d.currentPolicy(r.projectId)
    if(!p||p.checkoutMode!=='human'||!['usdc','ngn'].includes(p.settlementMode)||!p.capabilities.includes('hosted_checkout'))throw Error('This checkout is not accepting payments.')
    if(p.settlementMode!==(r.settlementMode||'usdc'))throw Error('Merchant settlement changed. Return to the store for a new checkout.')
    const cash=req.body?.paymentMethod==='cash_balance'
    if(req.body?.paymentMethod!==undefined&&!['cash_balance','stablecoins'].includes(req.body.paymentMethod))throw Error('Choose a valid payment method.')
    if(cash&&(r.settlementMode!=='ngn'||r.currency!=='NGN'||req.body?.network!=='base'||req.body?.asset!=='USDC'))throw Error('Cash balance is available for NGN bank checkout only.')
    const account=r.cashAccount||r.cashPayer
    const authenticatedPayer=cash||account?await d.cashPayer(req):undefined
    if(account&&(!authenticatedPayer||account.owner!==authenticatedPayer.owner||account.address!==authenticatedPayer.address))throw Error('Continue with the Pocket account selected for this checkout.')
    const payer=cash?authenticatedPayer:undefined

    if(r.checkoutUrl&&!r.switchable){if(cash!==!!r.cashPayer)throw Error('Continue with the selected payment method.');return res.json(publicRecord(r))}
    const chosen:Option|undefined=cash&&r.settlementByMethod?{network:'base',asset:'USDC',recipient:p.nairaSettlement!.refundAddress}:r.options.find(o=>o.network===req.body?.network&&o.asset===req.body?.asset)
    if(!chosen||!(cash&&r.settlementByMethod)&&!options(r.currency?p:{...p,profileCountry:undefined},d.enabled,!!r.settlementByMethod).some(o=>o.network===chosen.network&&o.asset===chosen.asset&&o.recipient===chosen.recipient))throw Error('This payment option is no longer available. Return to the store.')
    if(chosen.unavailableReason)throw Error(chosen.unavailableReason)
    if(r.switchable&&(!cash||r.settlementByMethod)){
      const routeKey=cash?'cash_balance':chosen.network+':'+chosen.asset
      const sameMethod=(record:Selection)=>!!record.cashPayer===cash
      let reused=false,recoverCash=false
      await d.mutate(s=>{
        const current=s.sessions[id]
        if(!valid(current,d.secret())||Date.parse(current.expiresAt)<=d.now())throw Error('Checkout expired.')
        const bound=current.cashAccount||current.cashPayer
        if(bound&&(!authenticatedPayer||bound.owner!==authenticatedPayer.owner||bound.address!==authenticatedPayer.address))throw Error('Continue with the Pocket account selected for this checkout.')
        // Preserve the immutable payer binding and the existing cash child when upgrading older sessions.
        if(current.cashPayer){current.cashAccount??=current.cashPayer;if(current.checkoutId&&current.checkoutUrl){current.routes??={};current.routes.cash_balance??={checkoutId:current.checkoutId,checkoutUrl:current.checkoutUrl}}}
        if(current.paymentLock){if(sameMethod(current)&&current.choice?.network===chosen.network&&current.choice.asset===chosen.asset){reused=true;current.integrity=sign(current,d.secret());return s}throw Error('Payment is already being confirmed. Continue with the current payment.')}
        if(current.selecting&&current.selecting!==routeKey)throw Error('Another payment option is being prepared. Try again.')
        if(!current.selecting&&current.checkoutId&&sameMethod(current)&&current.choice?.network===chosen.network&&current.choice.asset===chosen.asset){reused=true;current.integrity=sign(current,d.secret());return s}
        if(current.checkoutId!==req.body?.expectedCheckoutId)throw Error('Payment option changed in another tab. Reopen checkout.')
        const cached=current.routes?.[routeKey]
        if(cached){current.choice=chosen;current.cashPayer=payer;current.checkoutId=cached.checkoutId;current.checkoutUrl=cached.checkoutUrl;delete current.preparing;reused=true}
        else {recoverCash=cash&&current.selecting===routeKey&&!!current.preparing;current.selecting=routeKey;if(payer){current.cashAccount??=payer;current.preparing=true}}
        current.integrity=sign(current,d.secret());return s
      })
      if(reused)return res.json(publicRecord((await d.read()).sessions[id]))
      const reserved=(await d.read()).sessions[id]
      let made:Awaited<ReturnType<Child>>
      try{made=await child(r.currency?p:{...p,profileCountry:undefined},{...reserved,choice:chosen,cashPayer:payer},recoverCash)}
      catch(error){
        const rejected=cash&&!recoverCash&&businessVerificationBlocksOrder(error)
        if(!cash||rejected)await d.mutate(s=>{
          const current=s.sessions[id]
          if(valid(current,d.secret())&&current.selecting===routeKey&&!current.paymentLock){
            delete current.selecting
            if(rejected)delete current.preparing
            current.integrity=sign(current,d.secret())
          }
          return s
        })
        throw error
      }
      if(!/^chk(?:b|x)?_[a-zA-Z0-9]{8,40}$/.test(made.checkoutId)||!made.checkoutUrl.startsWith('/pay/c/'+made.checkoutId))throw Error('Checkout could not be verified.')
      await d.mutate(s=>{
        const current=s.sessions[id]
        if(!valid(current,d.secret()))throw Error('Checkout conflict.')
        // Same-route retries recover the same idempotent child after a lost response.
        if(current.routes?.[routeKey]?.checkoutId===made.checkoutId&&current.checkoutId===made.checkoutId)return s
        if(current.selecting!==routeKey||current.paymentLock)throw Error('Checkout conflict.')
        current.routes??={};current.routes[routeKey]=made;current.choice=chosen;current.cashPayer=payer;delete current.preparing;current.checkoutId=made.checkoutId;current.checkoutUrl=made.checkoutUrl;delete current.selecting;current.integrity=sign(current,d.secret());return s
      })
      return res.json(publicRecord((await d.read()).sessions[id]))
    }
    let recoverOnly=false
    await d.mutate(s=>{const current=s.sessions[id];if(!valid(current,d.secret())||Date.parse(current.expiresAt)<=d.now())throw Error('Checkout expired.');if(current.claimedCredit)throw Error('Payment has already been received for this checkout.');if(current.settlementByMethod&&!current.cashPayer){if(current.paymentLock||current.selecting||current.checkoutId!==req.body?.expectedCheckoutId)throw Error('Payment option changed. Reopen checkout to continue.');delete current.choice;delete current.checkoutId;delete current.checkoutUrl;}if(current.choice&&(current.choice.network!==chosen.network||current.choice.asset!==chosen.asset))throw Error('This checkout already has a payment option. Reopen it to continue.');if(current.choice&&(!!current.cashPayer!==cash||current.cashPayer&&(current.cashPayer.owner!==payer?.owner||current.cashPayer.address!==payer?.address)))throw Error('Continue with the selected payment method.');if(payer)current.cashPayer=payer;if(current.settlementMode==='ngn'){recoverOnly=!!current.preparing;current.preparing=true}current.choice=chosen;current.integrity=sign(current,d.secret());return s})
    r=(await d.read()).sessions[id]
    if(!valid(r,d.secret()))throw Error('Checkout could not be verified.')
    // Concurrent requests share one immutable route and one child idempotency key.
    const made=await child(r.currency?p:{...p,profileCountry:undefined},r,recoverOnly)
    if(!/^chk(?:b|x)?_[a-zA-Z0-9]{8,40}$/.test(made.checkoutId)||!made.checkoutUrl.startsWith('/pay/c/'+made.checkoutId))throw Error('Checkout could not be verified.')
    await d.mutate(s=>{const current=s.sessions[id];if(!valid(current,d.secret())||current.checkoutId&&current.checkoutId!==made.checkoutId)throw Error('Checkout conflict.');current.checkoutId=made.checkoutId;current.checkoutUrl=made.checkoutUrl;current.integrity=sign(current,d.secret());return s})
    return res.json(publicRecord((await d.read()).sessions[id]))
   }
   if(req.method!=='POST')return res.sendStatus(405)
   if(req.body?.checkoutMode!==undefined&&req.body.checkoutMode!=='human'||req.body?.swap||req.body?.agenticType)throw Error('Stablecoin selection supports human payments without swaps.')
   const p=await d.policy(req)
   if(!p||p.environment!=='live'||p.checkoutMode!=='human'||!['usdc','ngn'].includes(p.settlementMode)||!p.capabilities.includes('hosted_checkout'))return res.status(403).json({ok:false,error:'Payment selection requires an enabled live Checkout app.'})
   if(req.body?.asset!==undefined||req.body?.recipient!==undefined||req.body?.network!==undefined||req.body?.paymentOptions!==undefined||req.body?.rail!==undefined||req.body?.flexible||req.body?.providerFunding)throw Error('Use the saved payment options without a fixed asset or receiving address.')
   const amount=String(req.body?.amount||''),title=String(req.body?.title||'Payment request').trim().slice(0,100),returnUrl=String(req.body?.returnUrl||'')
   const ngnPrice=validateCheckoutCurrency(req.body?.currency===undefined?{}:(p),req.body?.currency,amount)
   if(!ngnPrice&&(!/^\d{1,6}(\.\d{1,6})?$/.test(amount)||Number(amount)<=0||Number(amount)>100000))throw Error('Enter a valid stablecoin amount.')
   if(!returnUrl.startsWith('https://')||!p.allowedOrigins.includes(new URL(returnUrl).origin))throw Error('Use an allowlisted HTTPS return URL.')
   const minutes=Number(req.body?.expiresInMinutes??15)
   if(!Number.isInteger(minutes)||minutes<5||minutes>1440)throw Error('Expiry must be between 5 and 1440 minutes.')
   const key=String(req.headers['idempotency-key']||'')
   if(!/^[a-zA-Z0-9:_-]{16,128}$/.test(key))throw Error('A valid Idempotency-Key header is required.')
   const hash=createHash('sha256').update(JSON.stringify([amount,title,returnUrl,minutes,...(ngnPrice?['NGN']:[])])).digest('hex'),scope=p.partnerId+':'+key
   const celoRecipient=ngnPrice&&p.celoCheckout&&await d.lunchroomCeloPilot(p.partnerId)?p.celoCheckout.recipient:undefined
   let result:Selection|undefined
   await d.mutate(s=>{const existing=s.sessions[s.keys[scope]];if(existing){if(!valid(existing,d.secret())||existing.requestHash!==hash)throw Error('Idempotency key conflict.');result=existing;return s}validateCheckoutCurrency(p,req.body?.currency,amount);if(Object.keys(s.sessions).length>=20000)throw Error('Checkout capacity reached.');const available=options(p,d.enabled,p.settlementMode==='ngn').filter(o=>!!o.unavailableReason||!ngnPrice||['USDC','USDT'].includes(o.asset));if(!available.length&&!(p.settlementMode==='ngn'&&ngnPrice))throw Error('No payment options are available.');const openedAt=d.now();const r:Selection={...(celoRecipient?{celoCredit:{recipient:celoRecipient,openedAt}}:{}),switchable:true as const,routes:{},...(p.settlementMode==='ngn'?{settlementByMethod:true as const}:{}),...(p.settlementMode==='ngn'?{settlementMode:'ngn' as const}:{}),...(ngnPrice?{currency:'NGN' as const}:{}),defaultNetwork:p.checkoutDefaultNetwork||p.payerDefaultNetwork||p.defaultNetwork,id:'chks_'+randomUUID().replace(/-/g,'').slice(0,24),projectId:p.partnerId,amount,title,merchantName:p.merchantName,brandImageUrl:p.brandImageUrl,returnUrl,expiresAt:new Date(openedAt+minutes*60000).toISOString(),options:available,requestHash:hash,integrity:''};r.integrity=sign(r,d.secret());s.sessions[r.id]=r;s.keys[scope]=r.id;result=r;return s})
   return res.status(201).json(publicRecord(result!))
  }catch(e){
    if(req.body?.paymentMethod==='cash_balance'&&businessVerificationBlocksOrder(e))return res.status(409).json({ok:false,code:'CASH_SETTLEMENT_UNAVAILABLE',error:'Cash balance is unavailable for this payment.'})
    return res.status(409).json({ok:false,error:e instanceof Error?e.message:'Checkout could not be prepared.'})
   }
 }
}
