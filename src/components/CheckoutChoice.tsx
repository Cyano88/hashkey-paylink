import {qrCheckoutHandoff} from '../lib/qrCheckoutHandoff'
import {CheckoutCountdown,CheckoutExpired,useCheckoutExpiry,checkoutSecondsLeft} from './CheckoutExpiry'
import CheckoutMerchant, { XPayCheckoutHeading } from './CheckoutMerchant'
import {CheckoutBackButton,CheckoutFooter,HashPayLinkCheckoutBrand} from './CheckoutChrome'
import {useEffect,useRef,useState} from 'react'
import {QRCodeSVG} from 'qrcode.react'
import {pocketStoreUrl} from '../lib/pocketStoreUrl'
import {checkoutHandoff} from '../lib/checkoutHandoff'
import {CheckoutUpcomingMethods} from './CheckoutPaymentMethods'
import {ChevronRightIcon} from '@heroicons/react/24/outline'
export default function CheckoutChoice({xpay=false,cashOnly=false,initialCash=false,stablecoinsEnabled=true,id,attempt,merchant,brandImageUrl,title,amount,onBrowser,onCash,onPocket,onHandoffChange,autoOpenPocket=false,expiresAt,returnUrl}:{xpay?:boolean;cashOnly?:boolean;initialCash?:boolean;stablecoinsEnabled?:boolean;onCash?:()=>void;onPocket?:()=>void;onHandoffChange?:(cash:boolean|null,opened:boolean)=>void;autoOpenPocket?:boolean;expiresAt?:string;returnUrl?:string;id:string;attempt?:string;merchant:string;brandImageUrl?:string;title?:string;amount:string;onBrowser:()=>void}) {
 const [opened,setOpened]=useState(autoOpenPocket)
 const fallback=new URLSearchParams(window.location.search).get('pocketFallback')==='1'
 const acceptsStablecoins=stablecoinsEnabled&&!cashOnly
 const acceptsCash=cashOnly||Boolean(onCash)
 const mixed=acceptsStablecoins&&acceptsCash
 const cash=cashOnly||(!acceptsStablecoins&&acceptsCash)||initialCash
 const [step,setStep]=useState<'menu'|'channel'|'web'>(fallback||autoOpenPocket?'channel':'menu')
 const navigation=useRef<HTMLDivElement>(null)
 const focusNavigation=useRef(false)
 useEffect(()=>{if(focusNavigation.current){navigation.current?.querySelector<HTMLElement>('button,a')?.focus();focusNavigation.current=false}},[step])
 const changeStep=(next:typeof step)=>{focusNavigation.current=true;setStep(next);setOpened(false);if(opened)onHandoffChange?.(cash,false)}
 const enterWeb=(useCash:boolean)=>{if(checkoutSecondsLeft(expiresAt)!==0)(useCash&&onCash?onCash:onBrowser)()}
 const [storeUrl,setStoreUrl]=useState('')
 useEffect(()=>{const controller=new AbortController();void fetch('/api/pocket/checkout-config',{signal:controller.signal}).then(r=>r.ok?r.json():null).then(data=>setStoreUrl(pocketStoreUrl(data?.playStoreUrl))).catch(()=>{});return()=>controller.abort()},[])
 const handoff=onPocket?null:id.startsWith('xp_')?qrCheckoutHandoff(id,mixed?null:cash):checkoutHandoff(id,attempt,mixed?null:cash)
 const seconds=useCheckoutExpiry(expiresAt)
 if(seconds===0)return <CheckoutExpired returnUrl={returnUrl} merchant={merchant} brandImageUrl={brandImageUrl}/>
 const android=/Android/i.test(navigator.userAgent)
 return <div className="mx-auto w-full max-w-md"><HashPayLinkCheckoutBrand/><section className="rounded-3xl border border-gray-200 bg-white p-6 text-gray-950 dark:border-white/10 dark:bg-[#101114] dark:text-white sm:p-8">
  <div>{step!=='menu'&&<CheckoutBackButton className="mb-3" onClick={()=>changeStep(step==='web'?'channel':'menu')}/>}</div>
  {xpay ? <XPayCheckoutHeading merchant={merchant}/> : <>
  <CheckoutMerchant name={merchant} logo={brandImageUrl}/>
  <h1 className="mt-4 break-words text-center text-3xl font-semibold tracking-tight">{amount || 'Payment request'}</h1></>}
  {title&&<p className="mt-2 text-center text-sm text-gray-500">{title}</p>}
  <CheckoutCountdown seconds={seconds}/>
  <div ref={navigation} className="mt-6">{step==='menu'?<section aria-label="Payment methods" className="divide-y divide-gray-100 overflow-hidden rounded-2xl border border-gray-200 dark:divide-white/10 dark:border-white/15">
   {(acceptsStablecoins||acceptsCash)&&<button type="button" onClick={()=>changeStep('channel')} className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left">
    <span className="flex w-14 shrink-0 justify-center"><img src="/pocket-mark.svg" alt="" width="36" height="36" className="dark:invert"/></span>
    <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
     <span className="text-sm font-semibold">Pocket</span>
     <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-white/10 dark:text-gray-300">{acceptsStablecoins?'Stablecoins':'Cash balance'}</span>
    </span>
    <ChevronRightIcon aria-hidden="true" className="h-5 w-5 shrink-0"/>
   </button>}
   <CheckoutUpcomingMethods xpay={xpay}/>
  </section>:step==='web'?<div className="space-y-3" aria-label="Choose how to pay">{(['Stablecoins','Cash balance'] as const).map(method=><button key={method} type="button" onClick={()=>enterWeb(method==='Cash balance')} className="flex min-h-12 w-full items-center justify-between rounded-2xl border border-gray-200 px-4 text-sm font-semibold dark:border-white/15">{method}<ChevronRightIcon aria-hidden="true" className="h-5 w-5"/></button>)}</div>:<div className="space-y-3" aria-label="Pocket payment options">
   {fallback&&storeUrl?<a href={storeUrl} className="flex min-h-12 w-full items-center justify-center rounded-full bg-gray-950 px-4 text-sm font-semibold text-white dark:bg-white dark:text-gray-950">Get Pocket</a>:<a href={handoff?(android?handoff.android:handoff.url):'#'} onClick={event=>{if(checkoutSecondsLeft(expiresAt)===0){event.preventDefault();return}if(onPocket){event.preventDefault();onPocket();return}setOpened(true);onHandoffChange?.(mixed?null:cash,true);if(!android){event.preventDefault()}}} className="flex min-h-12 w-full items-center justify-center rounded-full bg-gray-950 px-4 text-sm font-semibold text-white dark:bg-white dark:text-gray-950">{fallback?'Try opening Pocket':'Pay in Pocket app'}</a>}
   <button onClick={()=>mixed?changeStep('web'):enterWeb(cash)} className="min-h-12 w-full rounded-full border border-gray-200 px-4 text-sm font-semibold dark:border-white/15">Pay on web</button>
  </div>}</div>
  {step==='channel'&&fallback&&<p role="status" className="mt-4 text-center text-xs leading-5 text-gray-500">{storeUrl?'Pocket did not open. Get Pocket or continue on web.':'Pocket did not open. You can retry or continue on web.'}</p>}
  {step==='channel'&&opened&&handoff&&!android&&!fallback&&<div className="mt-6 text-center"><div className="mx-auto w-fit rounded-2xl bg-white p-3"><QRCodeSVG value={handoff.url} size={160}/></div><p role="status" className="mt-3 text-xs leading-5 text-gray-500">Scan with Pocket to review this payment. You can also continue in this browser.</p><p className="mt-2 text-xs text-gray-500">Opening the app does not send money.</p>{storeUrl&&<a href={storeUrl} className="mt-3 inline-flex min-h-11 items-center text-sm font-medium">Get Pocket</a>}</div>}
 </section><CheckoutFooter/></div>
}
