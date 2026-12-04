import {pocketApiUrl} from '../lib/pocketRoutes'
import {useRef,useState,useEffect} from 'react'
import {requestPocketPaymentApproval,takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {useAuthorizationSignature,useWallets} from '@privy-io/react-auth'
import {useCheckoutExpiry} from '../../components/CheckoutExpiry'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {pocketCeloReview,type CeloReview} from '../lib/pocketCeloReview'
import type {CheckoutSelectionView} from '../../lib/checkoutSelection'

export default function PocketCeloPriceReview({checkout}:{checkout:CheckoutSelectionView}){
 const {getAccessToken}=usePocketIdentity(),{wallets,ready}=useWallets()
 const embedded=wallets.filter(w=>w.walletClientType==='privy')
 const wallet=embedded.length===1?embedded[0]:undefined
 const [quote,setQuote]=useState<CeloReview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const [fee,setFee]=useState<{rfqId:string;networkFeeCelo:string;gasCovered:boolean;expiresAt:string}|null>(null)
 const feeSeconds=useCheckoutExpiry(fee?.expiresAt)
 const active=useRef<AbortController|null>(null)
 useEffect(()=>{setQuote(null);setFee(null);setBusy(false);setError('');return ()=>{active.current?.abort();active.current=null}},[checkout.id,wallet?.address])
 const seconds=useCheckoutExpiry(quote?.expiresAt)
 const current=quote&&quote.orderId===checkout.id&&quote.payer.toLowerCase()===wallet?.address.toLowerCase()&&seconds!==null&&seconds>0?quote:null
 const {generateAuthorizationSignature}=useAuthorizationSignature()
 const [phase,setPhase]=useState<'checking'|'ready'|'processing'|'paid'|'offline'|'failed'|'delayed'>('checking')
 const [statusCheck,setStatusCheck]=useState(0)
 async function paymentAction(action:string,body:Record<string,unknown>,signal:AbortSignal){
  const token=await getAccessToken()
  signal.throwIfAborted()
  if(!token)throw Error('Sign in to Pocket to continue.')
  const response=await fetch(pocketApiUrl('/api/v2/checkouts')+'?id='+encodeURIComponent(checkout.id)+'&action='+action,{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),
   signal:AbortSignal.any([signal,AbortSignal.timeout(45000)])})
  const data=await response.json()
  if(!response.ok||!data.ok)throw Error(data.error||'Could not check this payment.')
  return data
 }
 const actionRef=useRef(paymentAction);actionRef.current=paymentAction
 useEffect(()=>{
  if(!wallet)return
  const ctl=new AbortController()
  let timer:ReturnType<typeof setTimeout>
  setPhase('checking')
  async function check(){
   try{
    const data=await actionRef.current('status-celo-payment',{},ctl.signal)
    if(ctl.signal.aborted)return
    if(!['processing','ready','paid','failed','delayed'].includes(data.status))throw Error()
    setPhase(data.status)
    if(data.status==='processing')timer=setTimeout(check,8000)
   }catch{if(!ctl.signal.aborted)setPhase('offline')}
  }
  void check()
  return ()=>{ctl.abort();clearTimeout(timer)}
 },[checkout.id,wallet?.address,statusCheck])
 async function pay(){
  if(!wallet||!current||!fee?.gasCovered||active.current||phase!=='ready')return
  const ctl=new AbortController();active.current=ctl;setBusy(true);setError('')
  let sending=false
  try{
   const deadline=Math.min(Date.parse(current.expiresAt),Date.parse(fee.expiresAt))
   await requestPocketPaymentApproval({expiresAt:deadline,signal:ctl.signal})
   const approval=takePocketPaymentApproval()
   if(!approval)throw Error('Confirm with your Pocket PIN.')
   const {request}=await paymentAction('authorize-celo-payment',{rfqId:current.rfqId},ctl.signal)
   ctl.signal.throwIfAborted()
   const signed=await generateAuthorizationSignature(request)
   ctl.signal.throwIfAborted()
   if(Date.now()>=deadline)throw Error('Refresh the payment price.')
   sending=true
   await paymentAction('send-celo-payment',{rfqId:current.rfqId,signature:signed.signature,approval:approval.token,fee:fee.networkFeeCelo},ctl.signal)
   if(!ctl.signal.aborted){setPhase('processing');setStatusCheck(n=>n+1)}
  }catch(e){
   if(!ctl.signal.aborted){
    setError(e instanceof Error?e.message:'Could not approve this payment.')
    if(sending){setPhase('checking');setStatusCheck(n=>n+1)}
   }
  }finally{if(active.current===ctl){active.current=null;setBusy(false)}}
 }
 async function review(){
  if(!wallet||active.current)return
  const ctl=new AbortController();active.current=ctl;setBusy(true);setError('')
  try{
   const token=await getAccessToken()
   if(!token)throw Error('Sign in to Pocket to continue.')
   const result=await pocketCeloReview(checkout,token,wallet,ctl.signal)
      if(ctl.signal.aborted)return
   setQuote(result);setFee(null)
   const res=await fetch(pocketApiUrl('/api/v2/checkouts')+'?id='+encodeURIComponent(checkout.id)+'&action=estimate-celo-payment',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({rfqId:result.rfqId}),
    signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(20000)])})
   const body=await res.json()
   if(!res.ok||body.fee?.rfqId!==result.rfqId||!/^\d+(\.\d{1,18})?$/.test(body.fee.networkFeeCelo)||typeof body.fee.gasCovered!=='boolean'||!(Date.parse(body.fee.expiresAt)>Date.now())||Date.parse(body.fee.expiresAt)>Date.parse(result.expiresAt))throw Error('network_fee')
   if(!ctl.signal.aborted)setFee(body.fee)
  }catch(e){if(!ctl.signal.aborted)setError((e as {code?:number}).code===4001?'Wallet confirmation was cancelled.':(e as Error).message==='network_fee'?'Could not check the network fee.':'Could not get a payment price. Try again.')}
  finally{if(active.current===ctl){active.current=null;setBusy(false)}}
 }
 if(wallet&&phase!=='ready')return <div className="mt-5 text-center text-sm" role="status">{phase==='failed'?'Payment failed. Start a new checkout to try again.':phase==='delayed'?<>Payment confirmation is taking longer than usual.<button className="pocket-cta-primary mt-3 w-full" onClick={()=>setStatusCheck(n=>n+1)}>Check payment status</button></>:phase==='paid'?'Payment completed':phase==='processing'?'Payment processing':phase==='offline'?<button className="pocket-cta-primary w-full" onClick={()=>setStatusCheck(n=>n+1)}>Check payment status</button>:<span aria-label="Checking payment" className="mx-auto block h-4 w-24 rounded bg-current/10 animate-pulse"/>}</div>
 return <div className="mt-5 space-y-3">

  {current&&<dl className="space-y-2 text-sm"><div className="flex justify-between gap-4"><dt>You pay</dt><dd className="font-semibold tabular-nums">{current.debitUsdt} USDT</dd></div><div className="flex justify-between gap-4"><dt>Merchant receives</dt><dd className="font-semibold tabular-nums">{new Intl.NumberFormat('en-NG',{maximumFractionDigits:2}).format(Number(current.merchantCngn))} cNGN</dd></div>{fee?.rfqId===current.rfqId&&feeSeconds!==null&&feeSeconds>0&&<div className="flex justify-between gap-4"><dt>Estimated network fee</dt><dd className="font-semibold tabular-nums">{new Intl.NumberFormat('en',{maximumSignificantDigits:4}).format(Number(fee.networkFeeCelo))} CELO</dd></div>}<div className="flex justify-between text-xs text-gray-500"><dt>Price valid for</dt><dd className="tabular-nums">{seconds}s</dd></div></dl>}
  {current&&fee?.rfqId===current.rfqId&&feeSeconds!==null&&feeSeconds>0&&!fee.gasCovered&&<p role="status" className="text-center text-xs">Add CELO to cover the network fee.</p>}
  {error&&<p role="alert" className="text-center text-xs">{error}</p>}
  {ready&&!wallet&&<p role="status" className="text-center text-xs">Open your Celo wallet in Pocket to continue.</p>}
  {(!current||!fee||feeSeconds===0)&&<button type="button" disabled={busy||!ready||!wallet} onClick={()=>void review()} className="pocket-cta-primary flex w-full items-center justify-center gap-2" aria-busy={busy}>{busy&&<span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-r-transparent"/>}{busy?'Checking price':quote?'Refresh price':'Review price'}</button>}
  {current&&fee?.rfqId===current.rfqId&&feeSeconds!==null&&feeSeconds>0&&<button type="button" className="pocket-cta-primary w-full" disabled={busy||!fee.gasCovered} aria-busy={busy} onClick={()=>void pay()}>{busy?'Confirming payment':'Pay '+current.debitUsdt+' USDT'}</button>}
 </div>
}
