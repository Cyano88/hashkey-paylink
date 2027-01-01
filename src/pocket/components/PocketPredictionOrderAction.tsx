import {yearContract} from '../lib/yearContract'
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

type OrderStatus = 'completed'|'failed'|'cancelled'|'not_submitted'|'pending'|'awaiting_approval'

function orderFailureMessage(reason:unknown,direction:'buy'|'sell'='buy'){
  if(reason==='price_moved')return direction==='sell'?'Price moved beyond the reviewed limit. Your position was not sold; refresh the price to try again.':'Price moved beyond the reviewed limit. No prediction was placed; a Solana network fee was charged. Refresh the price to try again.'
  if(reason==='transaction_failed')return direction==='sell'?'The sale failed on Solana. Your position remains open; a network fee was charged.':'The order failed on Solana. Your World CASH was not spent, but a network fee was charged.'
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
  const contract=yearContract(ticker)
  if(contract)return contract.label
  const asset = ticker.match(/^WX(BTC|ANT|NVDA|ZEC|ETH|SOL|HYPE|XRP)/)?.[1]
  return ({BTC:'Bitcoin', ETH:'Ethereum', SOL:'Solana', NVDA:'NVIDIA',ZEC:'Zcash',ANT:'Anthropic',HYPE:'Hyperliquid', XRP:'XRP'} as Record<string,string>)[asset || ''] || 'Market'
}

export default function PocketPredictionOrderAction(p: Props) {
  const [status, setStatus] = useState<'idle'|'quoting'|'reviewing'|'signing'|'submitting'|'polling'>('idle')
  const [quoteToken, setQuoteToken] = useState<string|null>(null)
  const [review, setReview] = useState<Review|null>(null)
  const [error, setError] = useState('')
  const [approving,setApproving]=useState(false)
  const [updated,setUpdated]=useState(false)
  const access=useRef(p.getAccessToken)
  access.current=p.getAccessToken
  const locked = useRef(false)
  const mounted = useRef(true)
  const busyCallback = useRef(p.onBusyChange)
  busyCallback.current = p.onBusyChange
  const reviewCallback = useRef(p.onReview)
  reviewCallback.current = p.onReview

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; busyCallback.current(false) } }, [])
  useEffect(() => { busyCallback.current(approving || (status !== 'idle' && status !== 'reviewing')) }, [status,approving])

  const api = useCallback(async (body: Record<string, unknown>, approval?: string) => {
    const token = await access.current()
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
  }, [])

  const refresh = useCallback(async () => {
    if (locked.current) return
    locked.current = true
    setQuoteToken(null);setReview(null)
    setStatus('quoting')
    setError('')
    try {
      const data = await api({action: 'quote', payment:'CASH', series: p.ticker.split('-')[0], ticker: p.ticker, side: p.side, inputUnits: p.inputUnits})
      if (!mounted.current) return
      if (data.quote?.inputMint!=='CASHx9KJUStyftLFWGvEVf59SGeG9sh5FfcnZMVPCASH') throw Error('World CASH quote unavailable. Try again.')
      {
        setQuoteToken(null)
        setReview(null)
        if (data.quote?.ticker !== p.ticker || data.quote.side !== p.side || data.quote.inputUnits !== p.inputUnits || !Number.isFinite(data.closesAt) || data.closesAt * 1000 <= Date.now()) {
          throw Error('The order details changed. Review this market again.')
        }
      }
      reviewCallback.current({...data.quote, closesAt: data.closesAt, needsSol: Boolean(data.needsSol)})
      if (!data.sufficientBalance) {
        setError('Add SOL to your Solana wallet to cover this order.')
        setStatus('idle')
        return
      }
      if(!Number.isFinite(data.quote.expiresAt)||data.quote.expiresAt<=Date.now()||typeof data.quoteToken!=='string'||!data.quoteToken.trim()||
        !Number.isSafeInteger(data.quote.feeLamports)||data.quote.feeLamports<0||
        !Number.isSafeInteger(data.quote.fundingLamports)||data.quote.fundingLamports<0)throw Error('Could not verify the total cost. Try again.')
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
          p.onFailed(s === 'failed' ? orderFailureMessage(data.failureReason,'buy') : 'This order did not reach Solana.')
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
    if (review.expiresAt <= Date.now()) { takePocketPaymentApproval(); setUpdated(true); await refresh(); return }
    const approval = takePocketPaymentApproval()
    if (!approval) { setError('Confirm with your PIN or fingerprint.'); return }
    locked.current = true
    setStatus('signing')
    setError('')
    let challengeCreated = false
    let signed = false
    try {
      const session = await p.getSolanaSession()
      if(review.expiresAt<=Date.now()){locked.current=false;setUpdated(true);await refresh();return}
      const executed = await api({action: 'execute', quoteToken, circleUserToken: session.userToken}, approval.token)
      if (!executed.challengeId) throw Error('Approval could not start.')
      challengeCreated = true
      const signedTransaction = await executeCirclePredictionOrderChallenge({
        session, challengeId: executed.challengeId,
        prediction: {ticker: marketName(review.ticker), binary:!!yearContract(review.ticker), side: review.side, inputCash: displayUsdc(review.inputUnits), outcomeCash: displayOutcomeCash(review.outcomeUnits)},
      })
      signed = true
      if (!mounted.current) return
      setStatus('submitting')
      const submitted = await api({action: 'submit', quoteToken, signedTransaction})
      if (!mounted.current) return
      if (submitted.status === 'completed') { p.onCompleted({txHash: submitted.txHash, outcomeUnits: submitted.amountOut, filledInputUnits: submitted.filledInputUnits, partialFill: Boolean(submitted.partialFill)}); return }
      if (submitted.status === 'failed' || submitted.status === 'not_submitted') {
        p.onFailed(submitted.reason === 'cancelled' ? 'Order was cancelled before it reached Solana.' : submitted.status === 'failed' ? orderFailureMessage(submitted.failureReason,'buy') : 'This order did not reach Solana.')
        return
      }
      setStatus('polling')
      await poll(quoteToken)
    } catch (reason) {
      if(signed){
        if(mounted.current){setStatus('polling');await poll(quoteToken)}
        return
      }
      if (challengeCreated && !signed) await api({action: 'cancel', quoteToken}).catch(() => {})
      if (mounted.current) {
        setError((reason as Error).message || 'Order could not be submitted.')
        setStatus('idle')
      }
    } finally {
      locked.current = false
    }
  }, [api, quoteToken, review, p, poll, refresh])

  const busy = status !== 'idle' && status !== 'reviewing'
  const label = status === 'quoting' ? 'Updating price' : status === 'signing' ? 'Confirming' : status === 'submitting' ? 'Submitting' : status === 'polling' ? 'Confirming on Solana' : 'Confirm order'
  return <div className="pocket-bank-progress space-y-3">
    {error && <p role="alert" className="pocket-bank-payment-error">{error}</p>}
    {updated&&!error&&status==='reviewing'&&<p role="status" className="text-center text-sm">Price updated. Review the amounts and confirm.</p>}
    {status==='idle'?<button type="button" className="pocket-cta-primary w-full" onClick={()=>{setUpdated(true);void refresh()}}>Continue</button>:status === 'reviewing' && review ? (
      <PocketSlideAction
        onApprovalBusyChange={setApproving}
        onPrepare={async () => {
          if(review.expiresAt<=Date.now()){setUpdated(true);await refresh();throw Error('Review updated')}
        }}
        onConfirm={() => void confirm()}
        status={busy ? 'pending' : 'idle'}
        disabled={busy}
        labels={{idle: label, pending: 'Confirming', disabled: label}}
      />
    ) : (
      <button type="button" className="pocket-cta-primary w-full" aria-busy={busy} disabled><span>{label}</span></button>
    )}
  </div>
}
