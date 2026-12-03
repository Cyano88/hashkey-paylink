import CheckoutMerchant from './CheckoutMerchant'
import {CheckoutFooter,HashPayLinkCheckoutBrand} from './CheckoutChrome'
import {useEffect,useState} from 'react'

export function checkoutSecondsLeft(expiresAt:string|undefined,now=Date.now()) {
  const expiry=Date.parse(expiresAt||'')
  return Number.isFinite(expiry)?Math.max(0,Math.ceil((expiry-now)/1000)):null
}
export function useCheckoutExpiry(expiresAt?:string) {
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    const update=()=>setNow(Date.now())
    update()
    if(!expiresAt)return
    const timer=setInterval(update,1000)
    document.addEventListener('visibilitychange',update)
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update)}
  },[expiresAt])
  return checkoutSecondsLeft(expiresAt,now)
}
export function CheckoutCountdown({seconds}:{seconds:number|null}) {
  if(seconds===null)return null
  return <p role="timer" aria-live="off" className="mt-3 text-center text-xs tabular-nums text-gray-500">{seconds===0?'Checkout expired':`Time left ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`}</p>
}
export function checkoutMerchantReturn(returnUrl?:string){
  let destination:URL|undefined
  try {
    const url=new URL(returnUrl||'')
    if(url.protocol==='https:'&&!url.username&&!url.password)destination=url
  } catch {}
  const menu=destination?.origin==='https://app.hashpaylink.com'&&destination.pathname==='/launchroom'
  const href=menu?'https://app.hashpaylink.com/launchroom?menu=1':destination?.href
  return {menu,href}
}
export function CheckoutExpired({returnUrl,merchant,brandImageUrl}:{returnUrl?:string;merchant?:string;brandImageUrl?:string}) {
  const {menu,href}=checkoutMerchantReturn(returnUrl)
  return <main className="mx-auto flex min-h-[calc(100svh-6rem)] w-full max-w-md flex-col py-6 text-center text-gray-950 dark:text-white">
    <HashPayLinkCheckoutBrand/>
    <section className="flex flex-1 flex-col items-center justify-center px-4 py-10">
    {(merchant||brandImageUrl)&&<CheckoutMerchant name={merchant||'Merchant'} logo={brandImageUrl}/>}
    <h1 className="mt-6 text-xl font-semibold tracking-tight">Payment session expired</h1>
    <p className="mt-3 text-sm text-gray-500">{href?'Return to the merchant to start a new checkout.':'Start a new checkout on the merchant site.'}</p>
    {href&&<a href={href} className="mt-7 flex min-h-12 w-full max-w-xs items-center justify-center rounded-full bg-gray-950 px-4 text-sm font-semibold text-white dark:bg-white dark:text-gray-950">{menu?'Back to menu':merchant&&merchant!=='Merchant'?'Back to '+merchant:'Back to merchant'}</a>}
    </section>
    <CheckoutFooter/>
  </main>
}
