import {useEffect,useState} from 'react'
export function XPayCheckoutHeading({ merchant }: { merchant: string }) {
 return <header className="text-center">
  <p className="text-xs font-medium text-gray-500 dark:text-gray-400">XPay &middot; QR checkout</p>
  <h1 className="mt-2 break-words text-3xl font-semibold tracking-tight">Pay {merchant}</h1>
 </header>
}

export default function CheckoutMerchant({name,logo}:{name:string;logo?:string}){
 const [failed,setFailed]=useState(false)
 useEffect(()=>setFailed(false),[logo])
 const usable=Boolean(logo&&/^https:\/\//i.test(logo)&&logo.length<=400&&!failed)
 return <div className="text-center">{usable&&<img src={logo} alt="" referrerPolicy="no-referrer" onError={()=>setFailed(true)} className="mx-auto mb-3 h-10 max-w-full w-auto object-contain"/>}<p className="text-sm font-medium">{name}</p></div>
}
