import {useCallback, useEffect, useRef, useState} from 'react'
import PocketSlideAction from './PocketSlideAction'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {executeCirclePredictionOrderChallenge, type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {pocketApiUrl} from '../lib/pocketRoutes'

type Review = {
  ticker: string
  side: 'up'|'down'
  inputUnits: string
  outcomeUnits: string
  minimumOutcomeUnits: string
  feeLamports: number
  fundingLamports: number
  expiresAt: number
}

function quoteTermsNoWorse(reviewed:Review,fresh:Review){
  try{
    return reviewed.ticker===fresh.ticker&&reviewed.side===fresh.side&&reviewed.inputUnits===fresh.inputUnits&&
      BigInt(fresh.outcomeUnits)>=BigInt(reviewed.outcomeUnits)&&BigInt(fresh.minimumOutcomeUnits)>=BigInt(reviewed.minimumOutcomeUnits)&&
      fresh.feeLamports<=reviewed.feeLamports&&fresh.fundingLamports<=reviewed.fundingLamports
  }catch{return false}
}

type OrderStatus = 'completed'|'failed'|'cancelled'|'not_submitted'|'pending'|'awaiting_approval'

function orderFailureMessage(reason:unknown,direction:'buy'|'sell'='buy'){
  if(reason==='price_moved_preflight')return 'Price moved beyond the reviewed limit. No order was sent and no Solana fee was charged. Refresh the price to try again.'
  if(reason==='preflight_failed')return 'The order did not pass Solana’s preflight check. It was not sent and no Solana fee was charged. Refresh and try again.'
  if(reason==='price_moved')return direction==='sell'?'Price moved beyond the reviewed limit. Your position was not sold; refresh the price to try again.':'Price moved beyond the reviewed limit. No prediction was placed; a Solana network fee was charged. Refresh the price to try again.'
  if(reason==='transaction_failed')return direction==='sell'?'The sale failed on Solana. Your position remains open; a network fee was charged.':'The order failed on Solana. Your USDC was not spent, but a network fee was charged.'
  if(reason==='order_expired')return 'The sale did not complete. Your position remains open.'
  return direction==='sell'?'The sale did not complete. Check Activity for its status.':'The order did not complete. Check Activity for its status.'
}

type Props = {
  ticker: string
  side: 'up'|'down'
  inputUnits: string
  getAccessToken: () => Promise<string|null>
  getSolanaSession: () => Promise<SolanaEmailSession>
  onCompleted: (summary: {txHash?: string; outcomeUnits?: string; filledInputUnits?: string; partialFill?: boolean}) => void
  onFailed: (reason: string) => void
  onBusyChange: (busy: boolean) => void
  onReview: (review: Review & {closesAt: number; needsSol: boolean; shortfallLamports?:number}) => void
}

function displayOutcomeCash(units: string) {
  const n = Number(BigInt(units))
  return (n / 1e6).toLocaleString('en-US', {maximumFractionDigits: 6})
}

function displayUsdc(units: string) {
  return (Number(BigInt(units)) / 1e6).toLocaleString('en-US', {maximumFractionDigits: 6})
}

function marketName(ticker: string) {
  const asset = ticker.match(/^WX(BTC|ETH|SOL|HYPE|XRP)/)?.[1]
  return ({BTC:'Bitcoin', ETH:'Ethereum', SOL:'Solana', HYPE:'Hyperliquid', XRP:'XRP'} as Record<string,string>)[asset || ''] || 'Market'
}

export default function PocketPredictionOrderAction(p: Props) {
  const [status, setStatus] = useState<'idle'|'quoting'|'reviewing'|'signing'|'submitting'|'polling'>('idle')
  const [quoteToken, setQuoteToken] = useState<string|null>(null)
  const [review, setReview] = useState<Review|null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const locked = useRef(false)
  const mounted = useRef(true)
  const busyCallback = useRef(p.onBusyChange)
  busyCallback.current = p.onBusyChange
  const reviewCallback = useRef(p.onReview)
  reviewCallback.current = p.onReview

  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { busyCallback.current(status !== 'idle' && status !== 'reviewing') }, [status])

  const api = useCallback(async (body: Record<string, unknown>, approval?: string) => {
    const token = await p.getAccessToken()
    if (!token) throw Error('Sign in to Pocket.')
    const response = await fetch(pocketApiUrl('/api/pocket/world/order'), {
      method: 'POST',
      headers: {'content-type': 'application/json', authorization: 'Bearer ' + token, ...(approval ? {'x-pocket-payment-approval': approval} : {})},
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    const data = await response.json().catch(() => ({ok: false}))
    if (!response.ok || !data.ok) throw Object.assign(Error(data.error || 'Order unavailable.'), {status: response.status})
    return data
  }, [p.getAccessToken])

  const refresh = useCallback(async (noticeAfterRefresh='') => {
    if (locked.current) return
    locked.current = true
    setStatus('quoting')
    setError('')
    setNotice('')
    try {
      const data = await api({action: 'quote', series: p.ticker.split('-')[0], ticker: p.ticker, side: p.side, inputUnits: p.inputUnits})
      if (!mounted.current) return
      reviewCallback.current({...data.quote, closesAt: data.closesAt, needsSol: Boolean(data.needsSol), shortfallLamports:data.shortfallLamports})
      if (!data.sufficientBalance) {
        setError('Add SOL to your Solana wallet to cover this order.')
        setStatus('idle')
        return
      }
      setQuoteToken(data.quoteToken)
      setReview(data.quote)
      setStatus('reviewing')
      setNotice(noticeAfterRefresh)
    } catch (reason) {
      if (mounted.current) {
        setError((reason as Error).message || 'Order quote unavailable.')
        setStatus('idle')
      }
    } finally {
      locked.current = false
    }
  }, [api, p.ticker, p.side, p.inputUnits])

  useEffect(() => { void refresh() }, [refresh])

  const poll = useCallback(async (token: string) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (!mounted.current) return
      try {
        const data = await api({action: 'status', quoteToken: token})
        const s = data.status as OrderStatus
        if (s === 'completed') { p.onCompleted({txHash: data.txHash, outcomeUnits: data.amountOut, filledInputUnits: data.filledInputUnits, partialFill: Boolean(data.partialFill)}); return }
        if (s === 'failed' || s === 'not_submitted' || s === 'cancelled') {
          setStatus('reviewing')
          if(s==='not_submitted'&&data.failureReason==='price_moved_preflight'){
            locked.current=false
            await refresh('The price moved. Review the updated quote and confirm again.')
            return
          }
          p.onFailed(data.failureReason ? orderFailureMessage(data.failureReason,'buy') : s === 'failed' ? orderFailureMessage(undefined,'buy') : 'This order did not reach Solana.')
          return
        }
      } catch (reason) {
        if (!mounted.current) return
        if (attempt >= 59) { p.onFailed((reason as Error).message || 'Could not confirm the order.'); return }
      }
      await new Promise(r => setTimeout(r, 3_000))
    }
    if (mounted.current) p.onFailed('Order is still processing. Open Activity to check back.')
  }, [api, p, refresh])

  const confirm = useCallback(async () => {
    if (!quoteToken || !review || locked.current) return
    locked.current = true
    setStatus('quoting')
    setError('')
    setNotice('')
    let challengeCreated = false
    let signed = false
    let activeQuoteToken = quoteToken
    try {
      let approvedReview = review
      if (!(review.expiresAt > Date.now())) {
        const fresh = await api({action:'quote',series:p.ticker.split('-')[0],ticker:p.ticker,side:p.side,inputUnits:p.inputUnits})
        if (!mounted.current) return
        const next = fresh.quote as Review
        if (next.ticker !== p.ticker || next.side !== p.side || next.inputUnits !== p.inputUnits) throw Error('The order details changed. Reopen this market.')
        reviewCallback.current({...next, closesAt:fresh.closesAt, needsSol:Boolean(fresh.needsSol), shortfallLamports:fresh.shortfallLamports})
        setReview(next)
        setQuoteToken(fresh.quoteToken)
        if (!fresh.sufficientBalance) {
          setQuoteToken(null)
          setError('Add SOL to your Solana wallet to cover this order.')
          setStatus('idle')
          return
        }
        if (!quoteTermsNoWorse(review, next)) {
          setNotice('Terms changed. Potential payout: ' + displayOutcomeCash(next.outcomeUnits) + ' CASH. Minimum: ' + displayOutcomeCash(next.minimumOutcomeUnits) + ' CASH. SOL cost: ' + ((next.feeLamports + next.fundingLamports) / 1e9).toFixed(9) + '.')
          setStatus('reviewing')
          return
        }
        approvedReview = next
        activeQuoteToken = fresh.quoteToken
      }
      const approval = takePocketPaymentApproval()
      if (!approval) { setError('Confirm with your PIN or fingerprint.'); setStatus('reviewing'); return }
      setStatus('signing')
      const session = await p.getSolanaSession()
      const executed = await api({action: 'execute', quoteToken:activeQuoteToken, circleUserToken: session.userToken}, approval.token)
      if (!executed.challengeId) throw Error('Approval could not start.')
      challengeCreated = true
      const signedTransaction = await executeCirclePredictionOrderChallenge({
        session, challengeId: executed.challengeId,
        prediction: {ticker: marketName(approvedReview.ticker), side: approvedReview.side, inputUsdc: displayUsdc(approvedReview.inputUnits), outcomeCash: displayOutcomeCash(approvedReview.outcomeUnits)},
      })
      signed = true
      if (!mounted.current) return
      setStatus('submitting')
      const submitted = await api({action: 'submit', quoteToken:activeQuoteToken, signedTransaction})
      if (!mounted.current) return
      if (submitted.status === 'completed') { p.onCompleted({txHash: submitted.txHash, outcomeUnits: submitted.amountOut, filledInputUnits: submitted.filledInputUnits, partialFill: Boolean(submitted.partialFill)}); return }
      if (submitted.status === 'failed' || submitted.status === 'not_submitted') {
        setStatus('reviewing')
        if(submitted.status==='not_submitted'&&submitted.failureReason==='price_moved_preflight'){
          locked.current=false
          await refresh('The price moved. Review the updated quote and confirm again.')
          return
        }
        p.onFailed(submitted.reason === 'cancelled' ? 'Order was cancelled before it reached Solana.' : submitted.failureReason ? orderFailureMessage(submitted.failureReason,'buy') : submitted.status === 'failed' ? orderFailureMessage(undefined,'buy') : 'This order did not reach Solana.')
        return
      }
      setStatus('polling')
      await poll(activeQuoteToken)
    } catch (reason) {
      if (challengeCreated && !signed) await api({action: 'cancel', quoteToken:activeQuoteToken}).catch(() => {})
      if (mounted.current) {
        setError((reason as Error).message || 'Order could not be submitted.')
        setStatus('reviewing')
      }
    } finally {
      locked.current = false
    }
  }, [api, quoteToken, review, p, poll, refresh])

  const busy = status !== 'idle' && status !== 'reviewing'
  const label = status === 'quoting' ? 'Updating price' : status === 'signing' ? 'Confirming' : status === 'submitting' ? 'Submitting' : status === 'polling' ? 'Confirming on Solana' : 'Confirm order'
  return <div className="space-y-3">
    {error && <p role="alert" className="text-center text-sm text-red-600 dark:text-red-300">{error}</p>}
    {notice && <p role="status" className="text-center text-sm text-gray-600 dark:text-gray-300">{notice}</p>}
    {status === 'reviewing' && review ? (
      <PocketSlideAction
        onPrepare={async () => {}}
        onConfirm={() => void confirm()}
        status={busy ? 'pending' : 'idle'}
        disabled={busy}
        labels={{idle: notice ? 'Confirm updated order' : label, pending: label, disabled: label}}
      />
    ) : (
      <button type="button" className="pocket-cta-primary w-full" disabled={busy || !error} onClick={() => void refresh()}>
        {status === 'idle' && error ? 'Retry review' : label}
      </button>
    )}
  </div>
}
