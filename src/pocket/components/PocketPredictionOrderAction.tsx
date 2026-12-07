import {useCallback, useEffect, useRef, useState} from 'react'
import PocketSlideAction from './PocketSlideAction'
import PocketPoweredByWorld from './PocketPoweredByWorld'
import {takePocketPaymentApproval} from '../lib/pocketPaymentApproval'
import {executeCirclePredictionOrderChallenge, type SolanaEmailSession} from '../../lib/circleSolanaEmailWallet'
import {pocketApiUrl} from '../lib/pocketRoutes'

type Review = {
  ticker: string
  side: 'up'|'down'
  direction?: 'buy'|'sell'
  inputUnits: string
  outcomeUnits: string
  minimumOutcomeUnits: string
  outputUnits?: string
  minimumOutputUnits?: string
  inputMint?: string
  outputMint?: string
  executionMode?: 'sync'|'async'
  feeLamports: number
  fundingLamports: number
  expiresAt: number
}

type OrderStatus = 'completed'|'failed'|'cancelled'|'not_submitted'|'pending'|'awaiting_approval'

function orderFailureMessage(reason:unknown,direction:'buy'|'sell'='buy'){
  if(reason==='price_moved')return direction==='sell'?'Price moved beyond the reviewed limit. Your position was not sold; refresh the price to try again.':'Price moved beyond the reviewed limit. No prediction was placed; a Solana network fee was charged. Refresh the price to try again.'
  if(reason==='transaction_failed')return direction==='sell'?'The sale failed on Solana. Your position remains open; a network fee was charged.':'The order failed on Solana. Your USDC was not spent, but a network fee was charged.'
  if(reason==='order_expired')return 'The sale did not complete. Your position remains open.'
  return direction==='sell'?'The sale did not complete. Check Activity for its status.':'The order did not complete. Check Activity for its status.'
}

type Props = {
  ticker: string
  side: 'up'|'down'
  direction?: 'buy'|'sell'
  inputUnits: string
  getAccessToken: () => Promise<string|null>
  getSolanaSession: () => Promise<SolanaEmailSession>
  onCompleted: (summary: {txHash?: string; outcomeUnits?: string; filledInputUnits?:string; partialFill?:boolean}) => void
  onFailed: (reason: string) => void
  onBusyChange: (busy: boolean) => void
  onReview: (review: Review & {closesAt: number; needsSol: boolean}) => void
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

  const refresh = useCallback(async () => {
    if (locked.current) return
    locked.current = true
    setStatus('quoting')
    setError('')
    try {
      const data = await api({action: 'quote', direction:p.direction||'buy', series: p.ticker.split('-')[0], ticker: p.ticker, side: p.side, ...(p.direction==='sell'?{}:{inputUnits: p.inputUnits})})
      if (!mounted.current) return
      reviewCallback.current({...data.quote, closesAt: data.closesAt, needsSol: Boolean(data.needsSol)})
      if (!data.sufficientBalance) {
        setError('Add SOL to your Solana wallet to cover this order.')
        setStatus('idle')
        return
      }
      setQuoteToken(data.quoteToken)
      setReview(data.quote)
      setStatus('reviewing')
    } catch (reason) {
      if (mounted.current) {
        setError((reason as Error).message || 'Order quote unavailable.')
        setStatus('idle')
      }
    } finally {
      locked.current = false
    }
  }, [api, p.ticker, p.side, p.inputUnits, p.direction])

  useEffect(() => { void refresh() }, [refresh])

  const poll = useCallback(async (token: string) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (!mounted.current) return
      try {
        const data = await api({action: 'status', quoteToken: token})
        const s = data.status as OrderStatus
        if (s === 'completed') { p.onCompleted({txHash: data.txHash, outcomeUnits: data.amountOut,filledInputUnits:data.filledInputUnits,partialFill:Boolean(data.partialFill)}); return }
        if (s === 'failed' || s === 'not_submitted' || s === 'cancelled') {
          p.onFailed(s === 'failed' ? orderFailureMessage(data.failureReason,p.direction||'buy') : 'This order did not reach Solana.')
          return
        }
      } catch (reason) {
        if (!mounted.current) return
        if (attempt >= 59) { p.onFailed((reason as Error).message || 'Could not confirm the order.'); return }
      }
      await new Promise(r => setTimeout(r, 3_000))
    }
    if (mounted.current) p.onFailed('Order is still processing. Open Activity to check back.')
  }, [api, p])

  const confirm = useCallback(async () => {
    if (!quoteToken || !review || locked.current) return
    if (review.expiresAt <= Date.now()) { setError('Review expired. Refresh the price.'); await refresh(); return }
    const approval = takePocketPaymentApproval()
    if (!approval) { setError('Confirm with your PIN or fingerprint.'); return }
    locked.current = true
    setStatus('signing')
    setError('')
    let challengeCreated = false
    let signed = false
    try {
      const session = await p.getSolanaSession()
      const executed = await api({action: 'execute', quoteToken, circleUserToken: session.userToken}, approval.token)
      if (!executed.challengeId) throw Error('Approval could not start.')
      challengeCreated = true
      const signedTransaction = await executeCirclePredictionOrderChallenge({
        session, challengeId: executed.challengeId,
        prediction: {
          ticker: marketName(review.ticker), side: review.side, direction:review.direction||p.direction||'buy',
          inputAmount:displayUsdc(review.inputUnits), inputAsset:(review.direction||p.direction)==='sell'?marketName(review.ticker)+' '+(review.side==='up'?'Up':'Down'):'USDC',
          outputAmount:displayUsdc(review.outputUnits||review.outcomeUnits), outputAsset:(review.direction||p.direction)==='sell'?'CASH':'outcome tokens',
          inputUsdc:displayUsdc(review.inputUnits), outcomeCash:displayOutcomeCash(review.outcomeUnits),
        },
      })
      signed = true
      if (!mounted.current) return
      setStatus('submitting')
      const submitted = await api({action: 'submit', quoteToken, signedTransaction})
      if (!mounted.current) return
      if (submitted.status === 'completed') { p.onCompleted({txHash: submitted.txHash, outcomeUnits: submitted.amountOut,filledInputUnits:submitted.filledInputUnits,partialFill:Boolean(submitted.partialFill)}); return }
      if (submitted.status === 'failed' || submitted.status === 'not_submitted') {
        p.onFailed(submitted.reason === 'cancelled' ? 'Order was cancelled before it reached Solana.' : submitted.status==='failed'?orderFailureMessage(submitted.failureReason,p.direction||'buy'):'This order did not reach Solana.')
        return
      }
      setStatus('polling')
      await poll(quoteToken)
    } catch (reason) {
      if (challengeCreated && !signed) await api({action: 'cancel', quoteToken}).catch(() => {})
      if (mounted.current) {
        setError((reason as Error).message || 'Order could not be submitted.')
        setStatus('reviewing')
      }
    } finally {
      locked.current = false
    }
  }, [api, quoteToken, review, p, poll, refresh])

  const busy = status !== 'idle' && status !== 'reviewing'
  const label = status === 'quoting' ? 'Updating price' : status === 'signing' ? (p.direction==='sell'?'Confirming sale':'Confirming') : status === 'submitting' || status === 'polling' ? (p.direction==='sell'?'Completing sale':'Placing prediction') : (p.direction==='sell'?'Confirm sale':'Confirm prediction')
  return <div className="space-y-3">
    {error && <p role="alert" className="text-center text-sm text-red-600 dark:text-red-300">{error}</p>}
    <PocketPoweredByWorld compact />
    {status === 'reviewing' && review ? (
      <PocketSlideAction
        onPrepare={async () => {}}
        onConfirm={() => void confirm()}
        status={busy ? 'pending' : 'idle'}
        disabled={busy}
        labels={{idle: label, pending: label, disabled: label}}
      />
    ) : (
      <button type="button" className="pocket-cta-primary w-full" disabled>{label}</button>
    )}
  </div>
}
