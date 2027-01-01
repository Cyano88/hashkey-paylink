import type {SponsoredSwapReview} from '../lib/pocketSponsoredSwap'
import { pocketApiUrl } from '../lib/pocketRoutes'
import { type StockSwapQuote } from '../lib/pocketXStocksSwap'
export async function stockSwapRequest(getAccessToken: () => Promise<string | null>, body: Record<string, string>, options?:{signal?:AbortSignal}): Promise<{ quote: StockSwapQuote; quoteToken: string; sponsorship?:SponsoredSwapReview }> {
  const signal=options?.signal?AbortSignal.any([options.signal,AbortSignal.timeout(20_000)]):AbortSignal.timeout(20_000)
  const token = await getAccessToken()
  signal.throwIfAborted()
  if (!token) throw Error('Sign in to Pocket again.')
  const response = await fetch(pocketApiUrl('/api/pocket/xstocks/swap'), { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({...body,extendedReimbursement:'true'}), signal }).catch(()=>{throw Error('Price temporarily unavailable.')})
  const data = await response.json().catch(()=>{throw Error('Price temporarily unavailable.')})
  if (!response.ok || !data.ok || !data.quote) throw Error(response.status>=500?'Price temporarily unavailable.':data.error || 'Price temporarily unavailable.')
  return data
}
