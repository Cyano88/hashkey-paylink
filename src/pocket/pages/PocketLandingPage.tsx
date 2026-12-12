import {paymentTagline} from '../../lib/brandCopy'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import PocketPasskey from '../components/PocketPasskey'
import PocketAvatar from '../components/PocketAvatar'
import PocketEmailLogin from '../components/PocketEmailLogin'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketProfile from '../hooks/usePocketProfile'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'

export default function PocketLandingPage() {
  const navigate = useNavigate()
  const { ready, authenticated, email, getAccessToken } = usePocketIdentity()
  const profile = usePocketProfile({ authenticated, email, getAccessToken })
  const [authReadyTimedOut, setAuthReadyTimedOut] = useState(false)
  const [emailStep, setEmailStep] = useState<'email' | 'code'>('email')
  const enterPocket = () => navigate(`${POCKET_BASE_PATH}${POCKET_ROUTES.home}`)

  useEffect(() => {
    if (ready) {
      setAuthReadyTimedOut(false)
      return
    }
    const timeout = window.setTimeout(() => setAuthReadyTimedOut(true), 6_000)
    return () => window.clearTimeout(timeout)
  }, [ready])

  useEffect(() => {
    if (!authenticated || !profile.loaded || profile.busy || profile.loadError || !profile.profile) return
    enterPocket()
  }, [authenticated, profile.busy, profile.loadError, profile.loaded, profile.profile]) // eslint-disable-line react-hooks/exhaustive-deps

  if (authenticated) {
    return (
      <main data-pocket-auth="true" data-pocket-auth-surface className="fixed inset-0 z-40 bg-[#F5F5F7]" aria-hidden="true" />
    )
  }

  return (
    <div data-pocket-auth="true" data-pocket-auth-surface className="fixed inset-0 z-40 overflow-y-auto bg-[#F5F5F7] text-gray-950">
      <div aria-hidden="true" className="pointer-events-none fixed inset-x-[-20%] top-[-24rem] h-[40rem] rounded-full bg-black/[0.035] blur-3xl" />
      <main className="relative mx-auto flex min-h-[100dvh] w-full max-w-[560px] flex-col justify-center px-6 pb-[max(1.75rem,var(--pocket-safe-bottom))] pt-[max(1.25rem,var(--pocket-safe-top))] sm:px-10">
        <section className="flex flex-col items-center text-center">
          <PocketAvatar className="h-12 w-12" />
          <h1 className="mt-4 text-[22px] font-semibold leading-tight">Welcome to Pocket</h1>
          <p className="mt-2 text-sm font-normal text-gray-600 dark:text-zinc-400">Enter your email to continue.</p>
        </section>
        <section className="mt-6 space-y-2.5">
          {!ready ? (
            <button
              type="button"
              onClick={authReadyTimedOut ? () => window.location.reload() : undefined}
              disabled={!authReadyTimedOut}
              className="relative flex min-h-14 w-full items-center justify-center rounded-full bg-gray-950 px-6 text-sm font-semibold text-white shadow-sm transition-all active:scale-[0.98] disabled:cursor-wait"
            >
              {authReadyTimedOut ? (
                <span>Retry secure sign in</span>
              ) : (
                <span className="flex items-center gap-2.5" aria-live="polite">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/35 border-t-white" aria-hidden="true" />
                  Preparing secure sign in
                </span>
              )}
            </button>
          ) : (
            <><PocketEmailLogin onStepChange={setEmailStep} />{emailStep === 'email' && <PocketPasskey />}</>
          )}


          <footer className="pt-4 text-center">
            <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[11px] font-semibold text-gray-500">
              <Link to="/docs/terms" className="transition hover:text-gray-950">Terms</Link>
              <Link to="/docs/privacy" className="transition hover:text-gray-950">Privacy</Link>
              <a href="mailto:support@hashpaylink.com" className="transition hover:text-gray-950">Support</a>
            </div>
            <p className="mt-8 font-[system-ui,sans-serif] text-[13px] font-normal leading-5 text-zinc-600 dark:text-zinc-400">{paymentTagline}</p>
          </footer>
        </section>
      </main>
    </div>
  )
}
