import { pocketApiUrl } from '../lib/pocketRoutes'

const unavailable = 'The bridge service is temporarily unavailable.'
const parserError = /unexpected token|not valid json|unexpected end of json|<!doctype|<html/i

export async function crossBridgeRequest(getAccessToken: () => Promise<string | null>, body?: Record<string, unknown>, approval?: string) {
  const token = await getAccessToken()
  if (!token) throw Error('Sign in to bridge assets.')

  const readOnly = !body || ['status', 'quote', 'preview'].includes(String(body.action))
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(pocketApiUrl('/api/pocket/cross-bridge'), {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: 'Bearer ' + token,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(approval ? { 'x-pocket-payment-approval': approval } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      // The server may already have claimed this payment when an approval is slow.
      signal: AbortSignal.timeout(body?.action === 'prepare' && body.dispatch === true ? 90000 : 30000),
    })
    const result = await response.json().catch(() => null)
    if (response.ok && result?.ok === true) return result
    const gatewayFailure = [502, 503, 504].includes(response.status) || (response.ok && !result)
    if (readOnly && attempt === 0 && gatewayFailure) {
      await new Promise(resolve => setTimeout(resolve, 600))
      continue
    }
    const message = typeof result?.error === 'string' && !parserError.test(result.error) ? result.error : unavailable
    const feePriceUnavailable = message === 'Fresh bridge fee pricing is unavailable.'
    const verifying = ['circle_bridge_evidence_pending', 'bridge_source_evidence_pending'].includes(result?.code)
    const customerMessage = verifying
      ? body?.action === 'prepare' && body.dispatch !== true
        ? 'An earlier transfer is still being verified. Try again shortly.'
        : 'Transfer details are still being verified.'
      : result?.code === 'insufficient_native_celo' ? 'Insufficient CELO balance.' : feePriceUnavailable ? 'We could not update the fee. Try again.' : message
    throw Object.assign(Error(customerMessage), {
      estimate: result?.code === 'insufficient_balance' ? result.estimate : undefined,
      code: feePriceUnavailable ? 'fee_price_unavailable' : typeof result?.code === 'string' ? result.code : undefined,
    })
  }
}
