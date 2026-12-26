import type { Request } from 'express'
import { PrivyClient } from '@privy-io/server-auth'

type BankClient = Pick<PrivyClient, 'getVerificationKey' | 'verifyAuthToken' | 'getUserById'>

async function readKey(client: BankClient) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const unavailable = () => Object.assign(Error('Sign-in unavailable.'), { status: 503 })
  try {
    const key = await Promise.race([
      client.getVerificationKey(),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(unavailable()), 5000) }),
    ])
    if (!key) throw unavailable()
    return key
  } finally {
    clearTimeout(timer)
  }
}

// Only Privy's public app key is shared. Claims and the live user lookup are
// request-local. Expiry and failed key reads always require a fresh SDK client.
export function createBankVerifier(
  create: (id: string, secret: string) => BankClient = (id, secret) => new PrivyClient(id, secret),
  now = Date.now,
) {
  let current: { appId: string; until: number; key: Promise<string> } | undefined
  return async (req: Request, onVerifiedToken?: (owner:string) => void) => {
    const token = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (!token) throw Object.assign(Error('Sign in again.'), { status: 401 })
    const appId = process.env.PRIVY_APP_ID ?? process.env.VITE_PRIVY_APP_ID
    const secret = process.env.PRIVY_APP_SECRET
    if (!appId || !secret) throw Object.assign(Error('Sign-in unavailable.'), { status: 503 })
    const client = create(appId, secret)
    if (!current || current.appId !== appId || current.until <= now()) {
      const key = readKey(client)
      current = { appId, until: now() + 60_000, key }
      void key.catch(() => { if (current?.key === key) current = undefined })
    }
    const start = performance.now()
    const key = await current.key
    const keyed = performance.now()
    const claims = await client.verifyAuthToken(token, key)
    const checked = performance.now()
    // Only start owner-scoped reads after signature verification. The live
    // profile remains mandatory before the handler may act or return data.
    if (claims.userId) onVerifiedToken?.(claims.userId)
    const user = await client.getUserById(claims.userId)
    if (onVerifiedToken && performance.now()-start >= 500) {
      console.info('[gateway] auth ms', 'key', Math.round(keyed-start), 'token', Math.round(checked-keyed),
        'profile', Math.round(performance.now()-checked))
    }
    if (req.body?.action === 'recipients' || req.body?.account_number) {
      console.info('[bank-auth-ms]', JSON.stringify({
        stage:req.body?.action === 'recipients' ? 'recipients' : 'lookup',
        key:Math.round(keyed-start), token:Math.round(checked-keyed), profile:Math.round(performance.now()-checked),
      }))
    }
    if (!user || user.id !== claims.userId) throw Object.assign(Error('Sign in again.'), { status: 401 })
    const emailAccount = user.linkedAccounts.find(account => account.type === 'email')
    const email = emailAccount?.type === 'email' ? emailAccount.address.toLowerCase() : ''
    const verifiedAt = emailAccount?.type === 'email' ? emailAccount.latestVerifiedAt?.getTime() : undefined
    return { userId: claims.userId, email, sessionId: claims.sessionId,
      ...(Number.isFinite(verifiedAt) ? {emailVerifiedAt: verifiedAt} : {}) }
  }
}
export const verifyBankUser = createBankVerifier()
