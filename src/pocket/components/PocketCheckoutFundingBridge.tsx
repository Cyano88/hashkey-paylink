import PocketCashEntrySheet from './PocketCashEntrySheet'
import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {PocketQuoteSkeleton} from './PocketContentSkeletons'
import type {CrossBridgeNetwork} from '../lib/pocketCrossBridgeAssets'
const Bridge=lazy(()=>import('../pages/PocketSwapPage'))
export default function PocketCheckoutFundingBridge({cash=false,network,asset,onReturn,onOpenChange,stocks=false}:{stocks?:boolean;cash?:boolean;network:CrossBridgeNetwork;asset:string;onReturn():Promise<unknown>|unknown;onOpenChange?(open:boolean):void}){
 const identity=usePocketIdentity(),[open,setOpen]=useState(false),[error,setError]=useState('')
 const root=useRef<HTMLElement>(null)
 useEffect(()=>{if(!open)return;const previous=document.activeElement as HTMLElement|null;root.current?.focus();return()=>{if(previous?.isConnected)previous.focus()}},[open])
 const returning=useRef(false),owner=useRef(identity.email);owner.current=identity.email
 const close=useCallback(()=>{if(returning.current)return;returning.current=true;setOpen(false);onOpenChange?.(false);const account=owner.current;void Promise.resolve().then(onReturn).catch(()=>{if(owner.current===account)setError(stocks?'Could not refresh your stock balance. Reopen Portfolio.':'Could not update your balance. Return to payment to try again.')}).finally(()=>{returning.current=false})},[onReturn,onOpenChange])
 useEffect(()=>{setOpen(false);onOpenChange?.(false);setError('')},[identity.email,identity.authenticated])
 return <><button type="button" className="pocket-cta-primary mt-4 w-full" disabled={!identity.authenticated} onClick={()=>{setError('');setOpen(true);onOpenChange?.(true)}}>{stocks?'Fund Stock Cash':'Bridge funds'}</button>{error&&<p role="alert" className="mt-3 text-xs text-gray-500">{error}</p>}{open&&stocks&&<Suspense fallback={<PocketCashEntrySheet stocks swipeEntry dismissible onClose={close}><PocketQuoteSkeleton label="Opening stock funding"/></PocketCashEntrySheet>}><Bridge funding={{network:'xlayer',asset:'USDC',onClose:close,stocks:true}}/></Suspense>}</>
}
