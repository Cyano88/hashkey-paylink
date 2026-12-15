import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Loader2 } from './PocketIcons'

type Review = {
  changed: boolean
  remember(): void
  forget(): void
  take(): boolean
}
export const ConversionReviewContext = createContext<Review | null>(null)

export function ConversionReview({ terms, children }: { terms?: string; children: ReactNode }) {
  const intent = useRef<{ terms: string; until: number } | null>(null)
  const [changed, setChanged] = useState(false)
  const forget = () => { intent.current = null }
  useEffect(() => {
    const hidden = () => { if (document.hidden) forget() }
    document.addEventListener('visibilitychange', hidden)
    return () => { forget(); document.removeEventListener('visibilitychange', hidden) }
  }, [])
  const value = terms === undefined ? null : {
    changed,
    remember() {
      setChanged(false)
      intent.current = terms ? { terms, until: Date.now() + 15000 } : null
    },
    forget,
    take() {
      const prior = intent.current
      forget()
      if (!prior || document.hidden || Date.now() > prior.until) return false
      if (prior.terms === terms) return true
      setChanged(true)
      return false
    }
  }
  return <ConversionReviewContext.Provider value={value}>
    {children}
  </ConversionReviewContext.Provider>
}

export function ConversionRefreshButton({ busy, disabled, refresh }: { busy: boolean; disabled?: boolean; refresh(): unknown }) {
  const review = useContext(ConversionReviewContext)
  const loading = useRef(false)
  const tapped = useRef(false)
  useEffect(() => {
    // Still mounted after loading ends means no executable replacement arrived.
    if (loading.current && !busy) { review?.forget(); tapped.current = false }
    loading.current = busy
  }, [busy, review])
  return <button type="button" className="pocket-cta-primary w-full" disabled={busy || disabled} aria-busy={busy} onClick={() => {
    if (tapped.current) return
    tapped.current = true
    review?.remember()
    void Promise.resolve(refresh()).catch(() => review?.forget()).finally(() => { tapped.current = false })
  }}>{busy && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}{busy && tapped.current ? 'Confirming conversion' : 'Confirm conversion'}</button>
}
