import { clearPocketBrowserSession } from '../lib/pocketBrowserSession'
import { PRIVY_APP_ID } from '../../lib/authMode'
import { isPocketNativeRuntime } from '../lib/pocketRoutes'
import { usePrivy } from '@privy-io/react-auth'
import { useCallback } from 'react'
import { readPocketAccessToken } from '../lib/pocketAccessToken'
import { rememberCircleLogin } from '../lib/pocketCircleEntry'
import { skipSplashAfterSignOut } from './usePocketSessionSplash'

export function emailFromPocketPrivyUser(user: unknown) {
  const directEmail = (user as { email?: { address?: unknown } } | undefined)?.email?.address
  if (typeof directEmail === 'string') return directEmail.trim().toLowerCase()

  const linkedAccounts = (user as { linkedAccounts?: unknown } | undefined)?.linkedAccounts
  if (!Array.isArray(linkedAccounts)) return ''
  for (const account of linkedAccounts) {
    const record = account as { type?: unknown; address?: unknown; email?: unknown }
    if (record.type === 'email' && typeof record.address === 'string') return record.address.trim().toLowerCase()
    if (typeof record.email === 'string') return record.email.trim().toLowerCase()
  }
  return ''
}

export default function usePocketIdentity() {
  const { ready, authenticated, user, logout, getAccessToken } = usePrivy()
  const readAccessToken = useCallback(() => readPocketAccessToken(getAccessToken), [getAccessToken])
  const signOut = useCallback(async () => {
    skipSplashAfterSignOut()
    rememberCircleLogin('')
    try {
      if (user?.id && !isPocketNativeRuntime()) await clearPocketBrowserSession({userId:user.id,email:emailFromPocketPrivyUser(user),walletAppId:PRIVY_APP_ID || ''})
    } finally { await logout() }
  }, [logout, user])

  return {
    ready,
    authenticated,
    email: emailFromPocketPrivyUser(user),
    user,
    logout: signOut,
    getAccessToken: readAccessToken,
  }
}
