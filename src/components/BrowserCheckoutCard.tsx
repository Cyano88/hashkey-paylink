import CheckoutVerifiedCountry from './CheckoutVerifiedCountry'
import {qrCheckoutHandoff} from '../lib/qrCheckoutHandoff'
import {MoneyText,MoneyAmount} from './MoneyText'
import {formatPocketAssetAmount,formatPocketAmountLabel} from '../pocket/lib/pocketAmountDisplay'
import PocketCheckoutMethodChange from '../pocket/components/PocketCheckoutMethodChange'
import PocketFundingAddress from '../pocket/components/PocketFundingAddress'
import {checkoutPriceLabel,type CheckoutPricing} from '../lib/checkoutPricing'
import {usePrivy} from '@privy-io/react-auth'
import {prepareCheckoutReceiptContact} from '../lib/checkoutReceiptContact'
import {pocketFundingCode} from '../pocket/lib/pocketFundingCode'
import {readCheckoutPinReset} from '../pocket/lib/pocketCheckoutPinReset'
import {CheckoutCountdown,CheckoutExpired,useCheckoutExpiry,checkoutSecondsLeft} from './CheckoutExpiry'
import CheckoutMerchant from './CheckoutMerchant'
import {CheckoutFooter,HashPayLinkCheckoutBrand} from './CheckoutChrome'
import {checkoutMessage} from '../lib/checkoutMessage'
import CheckoutVerification,{checkoutVerificationLevel} from './CheckoutVerification'
import {useEffect,useRef,useState} from 'react'
import CheckoutPaymentChange from './CheckoutPaymentChange'
import {QRCodeSVG} from 'qrcode.react'
import PocketEmailLogin from '../pocket/components/PocketEmailLogin'
import {checkoutHandoff} from '../lib/checkoutHandoff'

type Props={onChoose?:()=>void;pricing?:CheckoutPricing;feeAsset?:string;totalAdditionalFee?:string;needsFunding?:boolean;expiresAt?:string;returnUrl?:string;quoteLoading?:boolean;brandImageUrl?:string;fundingHint?:string;asset?:string;signOut?:()=>Promise<void>;nameInput?:{value:string;onChange:(value:string)=>void};amountInput?:{value:string;currency:string;onChange:(value:string)=>void};id:string;attempt:string;merchant:string;title:string;amount:string;fiat:boolean;authenticated:boolean;email:string;network:string;networks:Array<{value:string;label:string}>;onNetwork:(value:string)=>void;walletReady:boolean;address:string;balance:string|null;shortfall:string|null;total:string|null;fee:string|null;busy:boolean;blocked:boolean;error:string;prepare:()=>Promise<void>;refresh:()=>Promise<unknown>;pay:()=>Promise<void>}
export default function BrowserCheckoutCard(p:Props){
 const {getAccessToken,ready,user}=usePrivy()
 const asset=p.asset||'USDC'
 const reset=readCheckoutPinReset(window.location.pathname+window.location.search)
 const seconds=useCheckoutExpiry(p.expiresAt)
 const [funding,setFunding]=useState(false),[localBusy,setLocalBusy]=useState(false),[error,setError]=useState('')
 const [verificationLevel,setVerificationLevel]=useState<'basic'|'advanced'|null>(null),[verifying,setVerifying]=useState(false)
 const lock=useRef(false),refreshRef=useRef(p.refresh);refreshRef.current=p.refresh
 const qr=p.id.startsWith('xp_');const handoff=qr?qrCheckoutHandoff(p.id,p.fiat):checkoutHandoff(p.id,p.attempt)
 async function run(action:()=>Promise<unknown>){if(lock.current||p.busy)return;lock.current=true;setLocalBusy(true);setError('');try{if(checkoutSecondsLeft(p.expiresAt)===0)throw Error('Checkout expired. Return to the store.');await action()}catch(e){const level=checkoutVerificationLevel(e);if(level)setVerificationLevel(level);setError((e as Error).message||'Please try again.')}finally{lock.current=false;setLocalBusy(false)}}
 useEffect(()=>{setFunding(false);setError('')},[p.network,p.address,p.email])
 useEffect(()=>{setVerificationLevel(null);setVerifying(false)},[p.network,p.email,p.authenticated])
 useEffect(()=>{if(!funding||seconds===0)return;let active=true,timer:ReturnType<typeof setTimeout>;const tick=async()=>{if(!active)return;if(document.visibilityState==='visible'&&!lock.current){lock.current=true;try{await refreshRef.current();if(active)setError('')}catch{if(active)setError('Balance could not be refreshed. Try again.')}finally{lock.current=false}}if(active)timer=setTimeout(tick,10000)};timer=setTimeout(tick,5000);return()=>{active=false;clearTimeout(timer)}},[funding,seconds===0])
 const busy=p.busy||localBusy
 const message=busy?'':checkoutMessage(error||p.error)
 const needsRefresh=p.walletReady&&(p.balance===null||p.total===null)
 const canFund=Boolean((p.shortfall||p.needsFunding)&&p.address)
 if(p.authenticated&&verifying&&verificationLevel)return <main className="mx-auto w-full max-w-md py-6 text-gray-950 dark:text-white"><HashPayLinkCheckoutBrand/><section className="rounded-3xl border border-gray-200 bg-white p-6 dark:border-white/10 dark:bg-[#101114] sm:p-8"><CheckoutMerchant name={p.merchant} logo={p.brandImageUrl}/><CheckoutVerification cashCheckout={p.fiat} email={p.email} level={verificationLevel} expired={seconds===0} onBack={()=>setVerifying(false)} onContinue={async()=>{if(checkoutSecondsLeft(p.expiresAt)===0)throw Error('Checkout expired. Return to the store.');await p.prepare();setError('');setVerificationLevel(null);setVerifying(false)}}/></section><CheckoutFooter/></main>
 if(seconds===0&&!busy)return <CheckoutExpired returnUrl={p.returnUrl} merchant={p.merchant} brandImageUrl={p.brandImageUrl}/>
 return <main className="mx-auto w-full max-w-md py-6 text-gray-950 dark:text-white"><HashPayLinkCheckoutBrand/><section className="rounded-3xl border border-gray-200 bg-white p-6 dark:border-white/10 dark:bg-[#101114] sm:p-8">
  <CheckoutMerchant name={p.merchant} logo={p.brandImageUrl}/>{!p.amountInput&&<h1 className="mt-3 text-center text-3xl font-semibold tracking-tight"><MoneyText>{checkoutPriceLabel(p.pricing,formatPocketAmountLabel(p.amount))}</MoneyText></h1>}{p.pricing&&<p className="mt-2 text-center text-sm text-gray-500">Payment: <MoneyText>{formatPocketAmountLabel(p.amount)}</MoneyText></p>}{p.title&&<p className="mt-2 text-center text-sm text-gray-500">{p.title}</p>}
  <CheckoutCountdown seconds={seconds}/>
  {ready===false?<div role="status" aria-label="Restoring your session" className="mt-8 h-24 animate-pulse rounded-2xl bg-gray-100"/>:!p.authenticated?<div className="mt-8"><PocketEmailLogin context="checkout" resetEmail={reset?.email}/></div>:<>
   <div className="mt-6 flex items-center justify-between gap-3">{p.fiat&&user?.id?<CheckoutVerifiedCountry key={user.id} payerEmail={p.email} getAccessToken={getAccessToken}/>:<p className="min-w-0 break-all text-xs text-gray-500">{p.email}</p>}{p.signOut&&<button disabled={busy} onClick={()=>void run(p.signOut!)} className="shrink-0 py-2 text-xs font-medium">Change account</button>}</div>
   {p.amountInput&&<label className="mt-5 block text-sm">Amount ({p.amountInput.currency})<input aria-label="Payment amount" inputMode="decimal" value={p.amountInput.value} disabled={busy} onChange={e=>{if(/^\d*(?:\.\d{0,6})?$/.test(e.target.value))p.amountInput!.onChange(e.target.value)}} className="mt-2 min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 dark:border-white/10"/></label>}
   {p.nameInput&&<label className="mt-5 block text-sm">Your name<input autoComplete="name" value={p.nameInput.value} disabled={busy} onChange={e=>p.nameInput!.onChange(e.target.value)} className="mt-2 min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 dark:border-white/10"/></label>}
   {!p.fiat&&p.networks.length>1&&<label className="mt-5 block text-sm">Payment network<select aria-label="Payment network" disabled={busy} value={p.network} onChange={e=>p.onNetwork(e.target.value)} className="mt-2 min-h-12 w-full rounded-xl border border-gray-200 bg-transparent px-3 dark:border-white/10">{p.networks.map(n=><option key={n.value} value={n.value}>{n.label}</option>)}</select></label>}
   {!p.fiat&&p.networks.length===1&&<div className="mt-5 flex items-center justify-between gap-3 text-sm"><span className="text-gray-500">Payment network</span><span>{p.networks[0].label}</span></div>}
   {p.pricing&&<div className="mt-5 flex items-center justify-between gap-3 text-sm"><span className="text-gray-500">Exchange rate</span><span>1 {p.pricing.paymentAsset} = <MoneyText>{checkoutPriceLabel({currency:'NGN',amount:p.pricing.rate},'')}</MoneyText></span></div>}
   {p.walletReady&&<div className="mt-5 flex items-center justify-between gap-3 rounded-2xl bg-gray-50 p-4 dark:bg-white/5"><span className="text-sm">{p.fiat?'Cash balance':asset+' balance'}</span>{p.balance===null&&message?<span className="text-xs text-gray-500">Unavailable</span>:p.balance===null?<span aria-label="Checking balance" className="h-4 w-20 animate-pulse rounded bg-gray-200 dark:bg-white/10"/>:<span className="text-sm font-semibold"><MoneyText>{formatPocketAmountLabel(p.balance+' '+asset)}</MoneyText></span>}</div>}
   {funding&&p.address&&<div className="mt-5 rounded-2xl border border-gray-200 p-4 text-center dark:border-white/10"><h2 className="text-sm font-semibold">{p.fiat?'Add cash':'Add '+asset}</h2><p className="mt-2 text-xs text-gray-500">{p.fundingHint||(p.shortfall?'Add at least '+formatPocketAssetAmount(p.shortfall,asset)+' '+asset+', including the current fees.':'Balance updated. Return to review your payment.')}</p><div className="mx-auto mt-4 w-fit rounded-xl bg-white p-3"><QRCodeSVG value={pocketFundingCode(p.address,p.network,asset)} size={160}/></div><PocketFundingAddress address={p.address}/><p className="mt-3 text-xs font-medium">Send {asset} on {p.networks.find(n=>n.value===p.network)?.label||p.network} only.</p><p className="text-xs leading-5 text-gray-500">This funds your wallet. Payment still requires your approval.</p>{!p.fiat&&<a href={/Android/i.test(navigator.userAgent)?handoff.android:handoff.url} className="mt-3 block py-3 text-sm font-medium">Manage funds in Pocket</a>}</div>}
   {p.walletReady&&p.total!==null&&p.fee!==null&&<dl className="mt-5 space-y-2 text-sm"><div className="flex justify-between"><dt className="text-gray-500">Fees</dt><dd><MoneyText>{formatPocketAmountLabel(p.fee+' '+(p.feeAsset||asset))}</MoneyText></dd></div><div className="flex justify-between font-semibold"><dt>You pay</dt><dd>{formatPocketAmountLabel(p.total+' '+asset)+(p.totalAdditionalFee?' + '+formatPocketAmountLabel(p.totalAdditionalFee):'')}</dd></div></dl>}
   {p.walletReady&&p.quoteLoading&&!canFund&&!message&&p.total===null&&<div aria-label="Checking fees" className="mt-5 space-y-3"><div className="h-4 animate-pulse rounded bg-gray-100 dark:bg-white/10"/><div className="h-4 animate-pulse rounded bg-gray-100 dark:bg-white/10"/></div>}
   {message?<p role="alert" className="mt-5 text-center text-sm leading-5 text-gray-500">{message}</p>:!p.walletReady&&<p className="mt-5 text-center text-sm leading-5 text-gray-500">Confirm your email to access your balance securely.</p>}
   <button disabled={busy||p.blocked||(!verificationLevel&&!funding&&!canFund&&Boolean(p.quoteLoading))} onClick={()=>void run(async()=>{if(verificationLevel){setVerifying(true);return}if(!p.walletReady){await p.prepare();return}if(funding){setFunding(false);return}if(canFund){setFunding(true);return}if(needsRefresh){await p.refresh();return}if(!qr)await prepareCheckoutReceiptContact({inlineVerification:true,checkoutId:p.id,network:p.network,payer:p.address,getAccessToken});await p.pay()})} className="mt-6 min-h-12 w-full rounded-full bg-gray-950 px-4 text-sm font-semibold text-white disabled:opacity-45 dark:bg-white dark:text-gray-950">{busy?'Please wait…':verificationLevel?'Verify identity':verificationLevel?'Verify identity':!p.walletReady?'Continue':funding?'Return to payment':canFund?'Add funds':needsRefresh?'Continue':'Pay securely'}</button>
   {p.walletReady&&!busy&&<button onClick={()=>void run(p.refresh)} className="mt-2 min-h-11 w-full text-xs text-gray-500">Update balance</button>}
  </>}
  {!qr&&<PocketCheckoutMethodChange id={p.id} busy={busy}/>}
  {!qr&&!p.fiat&&<CheckoutPaymentChange id={p.id} busy={busy}/>}
  <a onClick={event=>{if(p.onChoose){event.preventDefault();if(!busy)p.onChoose()}}} href={handoff.browser.replace('browser=1','choose=1')} className="mt-5 block py-2 text-center text-xs text-gray-500">Other ways to continue</a>
 </section><CheckoutFooter/></main>
}
