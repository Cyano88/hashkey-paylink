import { useEffect, useRef, useState } from 'react'
import { useLinkWithPasskey, useLoginWithPasskey, usePrivy } from '@privy-io/react-auth'
import { PRIVY_APP_ID } from '../../lib/authMode'
import { isPocketNativeRuntime, POCKET_HOSTNAME } from '../lib/pocketRoutes'

export default function PocketPasskey({ enroll = false }: { enroll?: boolean }) {
  const { ready, authenticated, user } = usePrivy()
  const { linkWithPasskey } = useLinkWithPasskey()
  const { loginWithPasskey } = useLoginWithPasskey()
  const [available, setAvailable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const pending = useRef(false)
  const linked = user?.linkedAccounts.some(account => account.type === 'passkey')

  useEffect(() => {
    if (!PRIVY_APP_ID || isPocketNativeRuntime() || location.hostname !== POCKET_HOSTNAME ||
        !window.isSecureContext || !window.PublicKeyCredential) return
    const controller = new AbortController()
    fetch('https://auth.privy.io/api/v1/apps/' + encodeURIComponent(PRIVY_APP_ID), {
      headers: { 'privy-app-id': PRIVY_APP_ID },
      signal: controller.signal,
    }).then(async response => {
      if (response.ok && (await response.json()).passkey_auth === true && !controller.signal.aborted) setAvailable(true)
    }).catch(() => {})
    return () => controller.abort()
  }, [])

  if (!ready || !available || authenticated !== enroll || (enroll && !user?.email?.address && !user?.linkedAccounts.some(a => a.type === 'email'))) return null

  async function submit() {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFeedback('')
    try {
      if (enroll) {
        await linkWithPasskey({ name: 'Pocket' })
        setFeedback('Passkey added to your Pocket account.')
      } else {
        await loginWithPasskey()
      }
    } catch {
      setFeedback(enroll ? 'Passkey setup did not finish. Try again when ready.' : 'Passkey sign-in did not finish. Try again or use email.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <div>
    <button type="button" disabled={busy || (enroll && linked)} onClick={() => void submit()}
      className="min-h-12 w-full rounded-2xl bg-white px-4 text-sm font-semibold text-gray-950 disabled:opacity-60 dark:bg-[#0D0D0D] dark:text-white">
      {enroll ? (linked ? 'Sign-in passkey added' : 'Add a sign-in passkey') : 'Sign in with a passkey'}
    </button>
    {feedback && <p role="status" className="mt-2 text-center text-sm">{feedback}</p>}
  </div>
}
