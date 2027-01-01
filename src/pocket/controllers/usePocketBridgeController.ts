import {pocketBridgeMax,bridgeBalanceText} from '../lib/pocketBridgeMaxQuote'
import {readCircleEvmBridgeReservation} from '../../lib/circleEvmEmailWallet'
import {applyPocketBridgeReservation} from '../lib/pocketBridgeReservation'
import { POCKET_BRIDGE_QUOTE_DEBOUNCE_MS } from '../lib/pocketBridgeQuoteTiming'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import usePocketQuoteExpired from '../hooks/usePocketQuoteExpired'
import {bridgeQuoteNeedsReview} from '../lib/pocketBridgeQuoteReview'
import { pocketBridgeDestinations } from '../lib/pocketBridgeNetworks'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bridgeCircleEvmEmailWallet, readCircleEvmBridgeChallenge, type CircleEvmEmailSession } from '../../lib/circleEvmEmailWallet'
import { readPocketBridgeQuote, recordPocketBridge, type PocketBridgeNetwork, type PocketBridgeQuote } from '../api/pocketBridgeClient'
import { bridgeCircleSolanaWallet } from '../lib/pocketSolanaBridge'
import { POCKET_BRIDGES_UPDATED, ambiguousMatchingBridge, readPocketBridgeTransfers, savePocketBridgeTransfer, type PocketPendingBridge } from '../lib/pocketPendingBridge'
import type { PocketSolanaEmailSession } from './usePocketWalletController'
import type { CirclePocketWallet } from '../models/pocketWallet'
import { registerPocketPaymentPreparer } from '../lib/pocketPaymentApproval'
import {pendingCashTopUp} from '../lib/pocketCashTopUp'

export type PocketBridgeStatus = 'idle' | 'quoting' | 'confirming'
export default function usePocketBridgeController(input: {
  enabled?: boolean
  owner: string
  source: PocketBridgeNetwork
  fixedDestination?: PocketBridgeNetwork
  purpose?: 'cash'
  sourceBalance: number
  sourceBalanceKnown?: boolean
  wallets: Partial<Record<PocketBridgeNetwork, CirclePocketWallet>>
  ensureWallet(network: PocketBridgeNetwork): Promise<CirclePocketWallet | null>
  getEvmSession(network: 'base' | 'arbitrum' | 'arc' | 'ethereum' | 'polygon', walletAddress: string): Promise<CircleEvmEmailSession>
  getSolanaSession(walletAddress: string): Promise<PocketSolanaEmailSession>
  getAccessToken(): Promise<string | null>
  refresh(): Promise<unknown>
  onTracked?(id: string): void
  onActivity(): void
}) {
  const latest = useRef(input)
  latest.current = input
  const destinations = useMemo(() => pocketBridgeDestinations(input.source), [input.source])
  const [destination, setDestinationState] = useState<PocketBridgeNetwork>(input.fixedDestination ?? destinations[0])
  const [amount, setAmount] = useState('')
  const [quote, setQuote] = useState<PocketBridgeQuote | null>(null)
  const quoteExpired=usePocketQuoteExpired(quote?.expiresAt)
  const [cancelled,setCancelled]=useState(false)
  const [status, setStatus] = useState<PocketBridgeStatus>('idle')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const lastAttempt = useRef('')
  const locked = useRef(false)
  useEffect(() => {
    const reconcile = () => {
      if (!lastAttempt.current || !input.owner) return
      try {
        const record = readPocketBridgeTransfers(input.owner, localStorage).find(item => item.id === lastAttempt.current)
        if (record?.progress === 'completed' || record?.progress === 'failed') {
          setError(''); setNotice(record.progress === 'completed' ? 'USDC bridged.' : 'Bridge was not completed.'); lastAttempt.current = ''
        } else if (record?.txHash) { setError(''); setNotice('Bridge in progress. Follow it in Activity.') }
      } catch { /* Keep the saved attempt for recovery. */ }
    }
    window.addEventListener(POCKET_BRIDGES_UPDATED, reconcile)
    return () => window.removeEventListener(POCKET_BRIDGES_UPDATED, reconcile)
  }, [input.owner])
  const maxRoute=useRef('');const maxRequested=useRef(false),retainedMax=useRef('');const [maxRefresh,setMaxRefresh]=useState(0)
  const quoteVersion = useRef(0)
 if(maxRequested.current&&maxRoute.current!==(input.owner+'|'+input.source+'|'+destination))maxRequested.current=false
  const invalidate = () => { maxRequested.current=false;retainedMax.current='';quoteVersion.current++; setQuote(null); setStatus('idle'); setError(''); setNotice('') }
  // Leaving the bridge form discards its unsigned draft and invalidates late quotes.
  // Submitted transfers remain in the separate recovery journal.
  useEffect(()=>{
    if(input.enabled===false&&!locked.current){invalidate();setAmount('');setCancelled(false)}
  },[input.enabled])
  const setMax = () => { if(locked.current||input.sourceBalanceKnown!==true)return;invalidate();maxRequested.current=true;maxRoute.current=input.owner+'|'+input.source+'|'+destination;setAmount(bridgeBalanceText(input.sourceBalance));setMaxRefresh(n=>n+1) }
  const updateAmount = (value: string) => { if (locked.current || value===amount) return; invalidate(); setAmount(value) }
  const setDestination = (network: PocketBridgeNetwork) => { if (network===destination || locked.current || input.fixedDestination && network !== input.fixedDestination) return; invalidate(); setDestinationState(network) }
  useEffect(() => {
    maxRequested.current=false;retainedMax.current='';quoteVersion.current++; setQuote(null)
    if (locked.current) return
    setDestinationState(current => input.fixedDestination ?? (destinations.includes(current) ? current : destinations[0]))
    setAmount(''); setStatus('idle'); setError(''); setNotice('')
  }, [input.source, input.owner, input.fixedDestination])
  const assertNewTransfer = useCallback(() => {
    const records = readPocketBridgeTransfers(input.owner, localStorage)
    if (input.purpose === 'cash' && pendingCashTopUp(records)) throw new Error('Your earlier cash top-up is still being checked. Resume it before adding again.')
    const match = ambiguousMatchingBridge(records, input.source, destination, amount)
    if (match) throw new Error('An earlier bridge for this amount and route has an unknown result. Check it in Activity before repeating it.')
  }, [input.owner, input.source, input.purpose, destination, amount])
  const refreshQuote = useCallback(async () => {
    const input = latest.current
    const version = ++quoteVersion.current
    if (input.enabled === false || !amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || input.source === destination) { setQuote(null); setStatus('idle'); return null }
    if (input.sourceBalanceKnown && Number(amount) > input.sourceBalance) { setQuote(null); setStatus('idle'); setError(''); return null }
    setStatus('quoting'); setError('')
    try {
      const accessToken = await input.getAccessToken()
      if (version !== quoteVersion.current) return null
      if (!accessToken) throw new Error('Sign in again to continue.')
      const sourceWallet=input.wallets[input.source] ?? await input.ensureWallet(input.source)
      if (version !== quoteVersion.current) return null
      if(!sourceWallet)throw Error('Open your source wallet before quoting.')
      const circleUserToken=input.source==='solana'?undefined:(await input.getEvmSession(input.source,sourceWallet.address)).userToken
      if (version !== quoteVersion.current) return null
      const isMax=maxRequested.current,request=async(value:string)=>({quote:await readPocketBridgeQuote({purpose:input.purpose,circleUserToken,accessToken,source:input.source,destination,amount:value})})
      const next=(isMax?await pocketBridgeMax(input.sourceBalance,6,request,()=>version===quoteVersion.current):await request(amount)).quote
      if (version !== quoteVersion.current) return null
      if(isMax&&next.amount!==amount){retainedMax.current=input.owner+'|'+input.source+'|'+destination+'|'+next.amount;setAmount(next.amount)}setQuote(next); setStatus('idle'); return next
    } catch (reason) {
      if (version === quoteVersion.current) { setQuote(null); setStatus('idle'); setError(reason instanceof Error ? reason.message : 'Could not update this bridge amount.') }
      return null
    }
  }, [amount, destination, input.source, input.owner, input.enabled, input.sourceBalance, input.sourceBalanceKnown])
  const quoteReader=useRef(refreshQuote);quoteReader.current=refreshQuote
  useEffect(() => {
    if (locked.current) return
    if(retainedMax.current===input.owner+'|'+input.source+'|'+destination+'|'+amount){retainedMax.current='';return}
    const timer = window.setTimeout(() => void quoteReader.current(), POCKET_BRIDGE_QUOTE_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [amount,destination,input.source,input.owner,input.enabled,maxRefresh])
  const prepare = useCallback(async () => {
    if(quote&&quote.expiresAt<=Date.now()){await refreshQuote();throw Error('Review refreshed quote')}
    try {
      assertNewTransfer()
      if (input.enabled === false || input.fixedDestination && destination !== input.fixedDestination || input.purpose === 'cash' && destination !== 'base') throw new Error('Reopen this funding route before continuing.')
      if (!quote) throw new Error('Update the amount before confirming.')
      const sourceWallet = input.wallets[input.source] ?? await input.ensureWallet(input.source)
      if (!sourceWallet) throw new Error('Open the source Pocket wallet before confirming.')
      if (input.source === 'solana') await input.getSolanaSession(sourceWallet.address)
      else await input.getEvmSession(input.source, sourceWallet.address)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not prepare this bridge.'); throw reason }
  }, [input, quote, assertNewTransfer,refreshQuote])
  useEffect(() => {
    if (input.enabled) return registerPocketPaymentPreparer(prepare)
  }, [prepare, input.enabled])
  const bridge = useCallback(async () => {
    if (locked.current) return
    locked.current = true; setSubmitting(true)
    const owner = input.owner
    let saved = false
    let attemptId = ''
    let approvalSession:CircleEvmEmailSession|undefined
    setCancelled(false)
    setError(''); setNotice('')
    try {
      assertNewTransfer()
      if (input.enabled === false || input.fixedDestination && destination !== input.fixedDestination || input.purpose === 'cash' && destination !== 'base') throw new Error('Reopen this funding route before continuing.')
      if(!quote)throw new Error('Review the amount before continuing.')
      const reviewed=quote
      const fresh = quote.expiresAt>Date.now()+5000?quote:await refreshQuote()
      if (!fresh) return
      if(bridgeQuoteNeedsReview(reviewed,fresh))throw new Error('Review the updated amount and fee.')
      if (Number(fresh.total) > input.sourceBalance) throw new Error('Amount plus fee is higher than your available balance.')
      const sourceWallet = input.wallets[input.source] ?? await input.ensureWallet(input.source)
      const destinationWallet = input.wallets[destination] ?? await input.ensureWallet(destination)
      if (!sourceWallet || !destinationWallet) throw new Error('Open both Pocket wallets before bridging.')
      const accessToken = await input.getAccessToken()
      if (!accessToken) throw new Error('Sign in again to bridge USDC.')
      const session = input.source === 'solana' ? await input.getSolanaSession(sourceWallet.address) : await input.getEvmSession(input.source, sourceWallet.address)
      if (latest.current.owner !== owner) return
      if(input.source!=='solana')approvalSession=session as CircleEvmEmailSession
      let active: PocketPendingBridge = { id: crypto.randomUUID(), purpose: input.purpose, source: input.source, destination, amount, review:{receive:fresh.receive,fee:fresh.fee,total:fresh.total},walletAddress: sourceWallet.address, createdAt: Date.now(), progress: 'needs_attention' }
      attemptId = active.id
      const persist = () => { lastAttempt.current = active.id; savePocketBridgeTransfer(owner, active, localStorage); saved = true }
      setStatus('confirming')
      const txHash = input.source === 'solana'
        ? await bridgeCircleSolanaWallet({ idempotencyKey:active.id, onBeforePrepare:persist, onReservation:state=>{active=applyPocketBridgeReservation(active,state);persist()}, purpose:input.purpose, quoteToken: fresh.quoteToken, session: session as PocketSolanaEmailSession, destination: destination as Exclude<PocketBridgeNetwork, 'solana'>, destinationAddress: destinationWallet.address, amount, accessToken, onBeforeSubmit: txHash => { active={...active,txHash};persist() } })
        : await bridgeCircleEvmEmailWallet({ purpose:input.purpose, quoteToken:fresh.quoteToken, privyAccessToken: accessToken, idempotencyKey: active.id, onBeforeChallenge:persist, onReservation:state=>{active=applyPocketBridgeReservation(active,state);persist()}, session: session as CircleEvmEmailSession, destination, destinationAddress: destinationWallet.address, amount, onChallenge: challengeId => { active = { ...active, challengeId }; persist() } })
      active = { ...active, txHash, progress: 'submitted' }
      persist()
      // Track this transfer independently. A new form must never resume or
      // rebroadcast the submitted attempt, even when the user enters it again.
      void recordPocketBridge({ accessToken, ...active, txHash, status: 'submitted' }).then(() => { if (latest.current.owner === owner) input.onActivity() }).catch(() => undefined)
      if (latest.current.owner !== owner) return
      quoteVersion.current++; setQuote(null); setAmount(''); setStatus('idle')
      setNotice(input.purpose==='cash'?'Your top-up is in progress.':'Bridge submitted. Follow its progress in Activity.')
      void input.refresh().catch(() => undefined)
      input.onActivity()
      input.onTracked?.(attemptId)
    } catch (reason) {
      if (latest.current.owner !== owner) return
      setStatus('idle')
      setError(reason instanceof Error ? reason.message : 'Could not complete this bridge.')
      if(saved&&approvalSession&&isPocketApprovalCancelled(reason)){
        try{
          const record=readPocketBridgeTransfers(owner,localStorage).find(r=>r.id===attemptId)
          if(record?.challengeId&&!record.txHash){
            const accessToken=await input.getAccessToken()
            if(!accessToken)throw Error('Sign in again to check this approval.')
            const reservation=await readCircleEvmBridgeReservation(approvalSession,record.id,accessToken)
            if(latest.current.owner!==owner)return
            if(reservation.managed){
              const reconciled=applyPocketBridgeReservation(record,reservation);savePocketBridgeTransfer(owner,reconciled,localStorage)
              if(reconciled.progress==='failed'){lastAttempt.current='';setError('');setNotice('');setCancelled(true);input.onActivity();return}
              throw Error('Wallet confirmation is still pending.')
            }
            const outcome=await readCircleEvmBridgeChallenge(approvalSession,record.challengeId)
            if(latest.current.owner!==owner)return
            if(outcome.failedWithoutTransaction||outcome.awaitingApproval){
              savePocketBridgeTransfer(owner,{...record,progress:'failed',approvalCancelled:true},localStorage)
              lastAttempt.current='';setError('');setNotice('');setCancelled(true);input.onActivity();return
            }
          }
        }catch{/* Unknown submission results retain recovery protection. */}
      }
      if (saved) {
        quoteVersion.current++; setQuote(null); setAmount('')
        setError('')
        setNotice('Your bridge is saved. Checking its status in Activity.')
        input.onActivity()
        input.onTracked?.(attemptId)
      }
    } finally { locked.current = false; setSubmitting(false) }
  }, [amount, destination, input, assertNewTransfer, refreshQuote, quote])
  return { maxLoading:status==='quoting'&&maxRequested.current,setMax,cancelled,quoteExpired,destinations, destination, setDestination, amount, setAmount: updateAmount, quote, status, error, notice, refreshQuote, bridge, submitting }
}
