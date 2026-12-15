import {useState,useEffect,type ReactNode} from 'react'
import PocketBottomSheet from './PocketBottomSheet'
import {POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT} from '../lib/pocketPaymentApproval'
export default function PocketStockFundingReview({title,busy,onClose,children}:{title?:string;busy:boolean;onClose():void;children:ReactNode;conversionTerms?:string}){
 const [cancelled,setCancelled]=useState(false)
 useEffect(()=>{
   const cancel=(e:Event)=>{if(!(e as CustomEvent).detail?.keepReview)setCancelled(true)}
   window.addEventListener(POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT,cancel)
   return ()=>window.removeEventListener(POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT,cancel)
 },[])
 useEffect(()=>{if(cancelled&&!busy){setCancelled(false);onClose()}},[cancelled,busy,onClose])
 return <PocketBottomSheet title={title||'Confirm funding'} swipeToClose showCloseButton={false} dismissOnBackdrop={false} dismissible={!busy} onBack={onClose} onClose={onClose}>
  <div className="pocket-bank-progress">{children}</div>
 </PocketBottomSheet>
}
