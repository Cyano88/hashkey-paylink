import {useEffect,useState,type ReactNode} from 'react'
import {POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT} from '../lib/pocketPaymentApproval'
import { ConversionReview } from './PocketConversionReview'
import PocketBottomSheet from './PocketBottomSheet'

/** The same review surface for every Pocket swap execution rail. */
export default function PocketSwapConfirmationSheet({children,busy,onClose,conversionTerms,title='Confirm swap'}:{children:ReactNode;busy:boolean;onClose():void;conversionTerms?:string;title?:string}){
 const [cancelRequested,setCancelRequested]=useState(false)
 useEffect(()=>{const cancel=(event:Event)=>{if(!(event as CustomEvent).detail?.keepReview)setCancelRequested(true)};window.addEventListener(POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT,cancel);return()=>window.removeEventListener(POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT,cancel)},[])
 useEffect(()=>{if(cancelRequested&&!busy){setCancelRequested(false);onClose()}},[cancelRequested,busy,onClose])
 return <PocketBottomSheet title={title} showCloseButton dismissOnBackdrop={false} dismissible={!busy} onClose={onClose}><ConversionReview terms={conversionTerms}>{children}</ConversionReview></PocketBottomSheet>
}
