import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { LoaderCircle } from 'lucide-react'

const SignOut = createContext<(() => Promise<void>) | null>(null)
export function useDeveloperSignOut() {
  const action = useContext(SignOut)
  const { logout } = usePrivy()
  return action ?? logout
}

export default function DeveloperSignOut({ children }: { children: ReactNode }) {
  const { logout, ready, authenticated } = usePrivy()
  const [phase, setPhase] = useState<'idle' | 'pending' | 'failed'>('idle')
  const locked = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const visible = phase !== 'idle'

  useLayoutEffect(() => {
    const modal = dialog.current
    if (!visible || !modal) return
    modal.showModal()
    return () => modal.close()
  }, [visible])

  useEffect(() => {
    if (!visible) return
    if (ready && !authenticated) {
      const timer = setTimeout(() => {
        locked.current = false
        setPhase('idle')
      }, 500)
      return () => clearTimeout(timer)
    }
    if (phase === 'pending') {
      const timer = setTimeout(() => setPhase('failed'), 20000)
      return () => clearTimeout(timer)
    }
  }, [visible, phase, ready, authenticated])

  async function signOut() {
    if (locked.current) return
    locked.current = true
    setPhase('pending')
    try {
      await logout()
    } catch {
      setPhase('failed')
    }
  }

  return <SignOut.Provider value={signOut}>
    {children}
    {visible && <dialog ref={dialog} aria-labelledby="signout-label" onCancel={event => event.preventDefault()}
      className="developer-signout m-auto rounded-2xl border-0 bg-white px-6 py-5 text-sm font-medium text-gray-950 shadow-lg dark:bg-neutral-900 dark:text-white">
      {phase === 'failed' && authenticated ? <>
        <p id="signout-label" role="alert">We couldn’t confirm sign-out.</p>
        <button type="button" className="developer-primary mt-4 w-full" onClick={() => window.location.reload()}>Reload to check your session</button>
      </> : <p id="signout-label" role="status" className="flex items-center gap-3">
        <LoaderCircle aria-hidden="true" className="h-5 w-5 motion-safe:animate-spin"/>Signing you out…
      </p>}
    </dialog>}
  </SignOut.Provider>
}
