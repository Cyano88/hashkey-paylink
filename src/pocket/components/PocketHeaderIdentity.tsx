import { isPocketId } from '../lib/pocketId'
import { useEffect, useState } from 'react'
import { copyToClipboard } from '../../lib/utils'
import PocketCopyToast from './PocketCopyToast'
import usePocketIdentity from '../hooks/usePocketIdentity'
import usePocketProfile from '../hooks/usePocketProfile'

export default function PocketHeaderIdentity({ onBalanceCard = false }: { onBalanceCard?: boolean }) {
  const { ready, authenticated, email, getAccessToken } = usePocketIdentity()
  const profile = usePocketProfile({ authenticated, email, getAccessToken })
  const [copied, setCopied] = useState(false)

  // Display-only cache: never used to authorize a payment or resolve a recipient.
  const cacheKey = email ? 'pocket:header-id:v1:' + email.trim().toLowerCase() : ''
  const currentProfile = profile.profile?.email.trim().toLowerCase() === email.trim().toLowerCase() ? profile.profile : null
  const liveId = authenticated ? currentProfile?.pocketId || '' : ''
  let cachedId = ''
  try { if (authenticated && cacheKey) cachedId = localStorage.getItem(cacheKey) || '' } catch { /* Storage is optional. */ }
  const pocketId = isPocketId(liveId) ? liveId : isPocketId(cachedId) ? cachedId : ''
  useEffect(() => {
    if (!authenticated || !cacheKey || !isPocketId(liveId)) return
    try { localStorage.setItem(cacheKey, liveId) } catch { /* Display-only cache. */ }
  }, [authenticated, cacheKey, liveId])
  const loadingId = !pocketId && (ready === false || (authenticated && !profile.loaded))
  const copyId = async () => {
    if (!pocketId) return
    await copyToClipboard(pocketId)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1_500)
  }
  return <>
    <button type="button" disabled={!pocketId} onClick={event => { event.preventDefault(); event.stopPropagation(); void copyId() }} title={pocketId} className="inline-flex h-7 w-24 max-w-full items-center truncate text-xs font-bold tabular-nums tracking-tight" aria-label="Copy full Pocket ID" aria-busy={loadingId}>{loadingId ? <span aria-label="Loading Pocket ID" className={'block h-3 w-16 animate-pulse rounded motion-reduce:animate-none ' + (onBalanceCard ? 'bg-white/15 dark:bg-gray-950/10' : 'bg-gray-200/85 dark:bg-white/[0.08]')} /> : <span className="truncate">{pocketId ? '@' + pocketId : '\u2014'}</span>}</button>
    {copied && <PocketCopyToast message="Pocket ID copied"/>}
  </>
}
