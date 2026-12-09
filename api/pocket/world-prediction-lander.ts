const LANDER_URL = 'https://lander.world.xyz'

export type LanderOutcome =
  | {kind: 'accepted'; signature: string}
  | {kind: 'rpc_error'; code: number|null; message: string; logs?: string[]}
  | {kind: 'http_error'; status: number; body: string}
  | {kind: 'network_error'; message: string}

export async function submitToWorldLander(signedTransactionBase64: string, now = Date.now()): Promise<LanderOutcome> {
  const key = process.env.WORLD_API_KEY
  if (!key) throw Error('World submission is not configured.')
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: Math.floor(now),
    method: 'sendTransaction',
    params: [signedTransactionBase64, {encoding: 'base64', skipPreflight: false, preflightCommitment: 'confirmed'}],
  })
  let response: Response
  try {
    response = await fetch(LANDER_URL, {
      method: 'POST',
      headers: {'content-type': 'application/json', 'x-api-key': key, accept: 'application/json'},
      body,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    })
  } catch (reason) {
    return {kind: 'network_error', message: (reason as Error).message || 'Lander unreachable.'}
  }
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    return {kind: 'http_error', status: response.status, body: text.slice(0, 500)}
  }
  let payload: {result?: unknown; error?: {code?: number; message?: string; data?: {logs?: unknown}}}
  try { payload = text ? JSON.parse(text) : {} } catch { return {kind: 'http_error', status: response.status, body: text.slice(0, 500)} }
  if (payload.error) {
    const logs = Array.isArray(payload.error.data?.logs) ? payload.error.data.logs.filter((line): line is string => typeof line === 'string').slice(0, 40) : undefined
    return {kind: 'rpc_error', code: typeof payload.error.code === 'number' ? payload.error.code : null, message: String(payload.error.message || 'Lander rejected the order.').slice(0, 500), ...(logs?.length ? {logs} : {})}
  }
  if (typeof payload.result !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,120}$/.test(payload.result)) {
    return {kind: 'http_error', status: response.status, body: 'Unexpected Lander response.'}
  }
  return {kind: 'accepted', signature: payload.result}
}
