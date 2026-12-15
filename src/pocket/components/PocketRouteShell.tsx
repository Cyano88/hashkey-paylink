import { useLayoutEffect, useEffect, useRef, useState, type ReactNode, type TouchEvent, type UIEvent } from 'react'
import { Capacitor } from '@capacitor/core'
import { Keyboard } from '@capacitor/keyboard'
import { useLocation, useNavigationType } from 'react-router-dom'
import PocketBottomNav, { type PocketNavTab } from './PocketBottomNav'
import PocketRefreshIndicator from './PocketRefreshIndicator'
import PocketKycPrompt from './PocketKycPrompt'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'
import { refreshPocketData } from '../lib/pocketRefresh'

const REFRESH_THRESHOLD = 66
const REFRESH_REVEAL_THRESHOLD = 48

export default function PocketRouteShell({
  active,
  children,
  onSelect,
  navigationDisabled = false,
  fixedPage = false,
  elasticFixedPage = false,
  compactFlow = false,
  scrollKey,
  contentKey,
  rail,
  refreshEnabled: requestedRefreshEnabled = true,
  restoreScroll = true,
  fixedHeader,
}: {
  active: PocketNavTab
  children: ReactNode
  onSelect: (tab: PocketNavTab) => void
  navigationDisabled?: boolean
  fixedPage?: boolean
  elasticFixedPage?: boolean
  compactFlow?: boolean
  scrollKey?: string
  contentKey?: string
  rail?: 'stablecoins' | 'xstocks'
  refreshEnabled?: boolean
  restoreScroll?: boolean
  fixedHeader?: ReactNode
}) {
  const { pathname, state, key: locationKey } = useLocation()
  const navigationType=useNavigationType()
  const path = pathname.slice(POCKET_BASE_PATH.length)
  const refreshEnabled = requestedRefreshEnabled && path === POCKET_ROUTES.home
  const hideNavigation = [POCKET_ROUTES.transfer, POCKET_ROUTES.send, POCKET_ROUTES.receive, POCKET_ROUTES.deposit, POCKET_ROUTES.swap, POCKET_ROUTES.usdc, POCKET_ROUTES.bank, '/xstocks/send', '/xstocks/receive', '/xstocks/detail'].includes(path) || path === POCKET_ROUTES.bills || path.startsWith(POCKET_ROUTES.bills + '/')
  const scrollPath=pathname+(scrollKey?':'+scrollKey:'')
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [headerHeight, setHeaderHeight] = useState(() => Math.ceil(document.querySelector<HTMLElement>('[data-hashpaylink-top-nav]')?.getBoundingClientRect().bottom ?? 0))
  const [pullDistance, setPullDistance] = useState(0)
  const [pullDragging, setPullDragging] = useState(false)
  const pullEdge = useRef<'top' | 'bottom' | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshMessage, setRefreshMessage] = useState('')
  const scrollerRef = useRef<HTMLDivElement>(null)
  const fixedHeaderRef = useRef<HTMLDivElement>(null)
  const [fixedHeaderHeight, setFixedHeaderHeight] = useState(0)
  useLayoutEffect(() => {
    const header = fixedHeaderRef.current
    if (!header) { setFixedHeaderHeight(0); return }
    const measure = () => setFixedHeaderHeight(header.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(header)
    return () => observer.disconnect()
  }, [Boolean(fixedHeader)])
  const lastScroll=useRef<Record<string,number>>({})
  const scrollFrame = useRef<number | null>(null)
  const pullStartY = useRef<number | null>(null)
  const pullStartX = useRef(0)
  const refreshEligible = useRef(false)
  const pullDistanceRef = useRef(0)
  const refreshTriggered = useRef(false)
  const refreshInFlight = useRef(false)

  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>('[data-hashpaylink-top-nav]')
    if (!header) { setHeaderHeight(0); return }
    const updateHeaderHeight = () => setHeaderHeight(Math.ceil(header.getBoundingClientRect().bottom))
    updateHeaderHeight()
    const observer = new ResizeObserver(updateHeaderHeight)
    observer.observe(header)
    window.addEventListener('resize', updateHeaderHeight)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateHeaderHeight)
    }
  }, [pathname])

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    if (fixedPage) { scroller.scrollTop = 0; return }
    const saved = restoreScroll ? lastScroll.current[scrollPath] ?? Number(window.sessionStorage.getItem(`pocket:scroll:${scrollPath}`) || 0) : 0
    scroller.scrollTop = Number.isFinite(saved) && saved > 0 ? saved : 0
    return () => {
      if (scrollFrame.current !== null) window.cancelAnimationFrame(scrollFrame.current)
      scrollFrame.current=null
      window.sessionStorage.setItem(`pocket:scroll:${scrollPath}`, String(lastScroll.current[scrollPath] ?? saved))
    }
  }, [scrollPath, fixedPage, restoreScroll])

  const rememberScroll = (event: UIEvent<HTMLDivElement>) => {
    const top = event.currentTarget.scrollTop
    lastScroll.current[scrollPath]=top
    if (scrollFrame.current !== null) return
    scrollFrame.current = window.requestAnimationFrame(() => {
      window.sessionStorage.setItem(`pocket:scroll:${scrollPath}`, String(top))
      scrollFrame.current = null
    })
  }

  const startPull = (event: TouchEvent<HTMLDivElement>) => {
    pullStartY.current = null
    pullEdge.current = null
    refreshEligible.current = false
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target) || document.querySelector('[data-pocket-sheet]')) return
    if (compactFlow || (fixedPage && !elasticFixedPage) || keyboardOpen || inputFocused || navigationDisabled || refreshInFlight.current || event.touches.length !== 1 || (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true], [role=slider]'))) return
    pullDistanceRef.current = 0
    setPullDistance(0)
    setPullDragging(false)
    refreshEligible.current = (scrollerRef.current?.scrollTop ?? 0) <= 1
    refreshTriggered.current = false
    pullStartY.current = event.touches[0].clientY
    pullStartX.current = event.touches[0].clientX
  }

  const runRefresh = async () => {
    if (!refreshEnabled || refreshInFlight.current || refreshTriggered.current) return
    refreshInFlight.current = true
    refreshTriggered.current = true
    pullStartY.current = null
    setRefreshMessage('')
    setRefreshing(true)
    pullDistanceRef.current = REFRESH_THRESHOLD
    setPullDistance(REFRESH_THRESHOLD)
    try {
      await Promise.all([refreshPocketData(), new Promise(resolve => window.setTimeout(resolve, 350))])
    } catch {
      setRefreshMessage('Refresh is taking longer. Pull down to retry.')
    } finally {
      refreshInFlight.current = false
      pullDistanceRef.current = 0
      setRefreshing(false)
      setPullDistance(0)
    }
  }

  const cancelPull = () => {
    pullStartY.current = null
    pullEdge.current = null
    refreshEligible.current = false
    setPullDragging(false)
    if (!refreshInFlight.current) { pullDistanceRef.current = 0; setPullDistance(0) }
  }

  const movePull = (event: TouchEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current
    if (pullStartY.current === null || !scroller) return
    if (event.touches.length !== 1) { cancelPull(); return }
    const y = event.touches[0].clientY
    const distance = y - pullStartY.current
    if (Math.abs(event.touches[0].clientX - pullStartX.current) > Math.max(18, Math.abs(distance))) {
      cancelPull(); return
    }
    if (!pullEdge.current) {
      const atTop = scroller.scrollTop <= 1
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
      if (atTop && distance > 6) pullEdge.current = 'top'
      else if (atBottom && distance < -6) pullEdge.current = 'bottom'
      else if ((atTop && distance >= 0) || (atBottom && distance <= 0)) return
      else { pullStartY.current = y; return }
    }
    const outward = pullEdge.current === 'top' ? distance : -distance
    if (outward <= 0) { cancelPull(); return }
    // Increasing resistance, bounded travel; native momentum handles ordinary scrolling.
    const limit = pullEdge.current === 'top' ? 104 : 72
    const stretch = limit * (1 - Math.exp(-Math.max(0, outward - 6) / 150))
    const nextDistance = pullEdge.current === 'top' ? stretch : -stretch
    setPullDragging(true)
    pullDistanceRef.current = nextDistance
    setPullDistance(nextDistance)
  }

  const finishPull = () => {
    const shouldRefresh = refreshEnabled && refreshEligible.current && pullEdge.current === 'top' && pullDistanceRef.current >= REFRESH_THRESHOLD
    pullStartY.current = null
    pullEdge.current = null
    setPullDragging(false)
    if (shouldRefresh && !refreshInFlight.current && !refreshTriggered.current) { void runRefresh(); return }
    if (!refreshInFlight.current) { pullDistanceRef.current = 0; setPullDistance(0) }
  }

  useEffect(() => { cancelPull() }, [scrollPath, fixedPage, keyboardOpen, inputFocused])

  useEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller) return
    const retainBoundaryPull = (event: globalThis.TouchEvent) => {
      if (pullStartY.current === null || event.touches.length !== 1 || !event.cancelable) return
      const dy = event.touches[0].clientY - pullStartY.current
      const dx = Math.abs(event.touches[0].clientX - pullStartX.current)
      if (dx > Math.max(18, Math.abs(dy))) return
      const atTop = scroller.scrollTop <= 1
      const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
      // Let normal content pan natively; retain only the outward edge stretch.
      if ((atTop && dy > 6) || (atBottom && dy < -6) || pullEdge.current) event.preventDefault()
    }
    scroller.addEventListener('touchmove', retainBoundaryPull, { passive: false })
    return () => scroller.removeEventListener('touchmove', retainBoundaryPull)
  }, [])

  useEffect(() => {
    // Always settle the stretch if the browser interrupts or loses the gesture.
    const settle = () => cancelPull()
    window.addEventListener('touchend', settle)
    window.addEventListener('touchcancel', settle)
    window.addEventListener('blur', settle)
    return () => {
      window.removeEventListener('touchend', settle)
      window.removeEventListener('touchcancel', settle)
      window.removeEventListener('blur', settle)
    }
  }, [])

  useEffect(() => {
    const editable = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches('textarea, input:not([inputmode=none]):not([readonly]):not([disabled]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file])') || target.isContentEditable)
    let timer: ReturnType<typeof setTimeout>
    const focus = () => { clearTimeout(timer); setInputFocused(editable(document.activeElement)) }
    const blur = () => { clearTimeout(timer); timer = setTimeout(focus, 160) }
    document.addEventListener('focusin', focus); document.addEventListener('focusout', blur)
    return () => { clearTimeout(timer); document.removeEventListener('focusin', focus); document.removeEventListener('focusout', blur) }
  }, [])

  useEffect(() => {
    if (Capacitor.isNativePlatform()) {
      let disposed = false
      const handles: Array<{ remove(): Promise<void> }> = []
      const subscriptions = [
        Keyboard.addListener('keyboardWillShow', () => { if (!disposed) setKeyboardOpen(true) }),
        Keyboard.addListener('keyboardDidShow', () => { if (!disposed) setKeyboardOpen(true) }),
        Keyboard.addListener('keyboardWillHide', () => { /* Keep navigation hidden until the keyboard is fully closed. */ }),
        Keyboard.addListener('keyboardDidHide', () => { if (!disposed) { setKeyboardOpen(false); setInputFocused(false) } }),
      ]
      subscriptions.forEach(pending => {
        void pending.then(handle => {
          if (disposed) void handle.remove().catch(() => undefined)
          else handles.push(handle)
        }).catch(() => undefined)
      })
      return () => {
        disposed = true
        handles.forEach(handle => { void handle.remove().catch(() => undefined) })
      }
    }
    if (!window.matchMedia('(max-width: 767px)').matches) {
      setKeyboardOpen(false)
      return
    }
    const viewport = window.visualViewport
    const updateKeyboardState = () => {
      const viewportHeight = viewport?.height ?? window.innerHeight
      setKeyboardOpen(window.innerHeight - viewportHeight > 140)
    }
    updateKeyboardState()
    viewport?.addEventListener('resize', updateKeyboardState)
    window.addEventListener('resize', updateKeyboardState)
    return () => {
      viewport?.removeEventListener('resize', updateKeyboardState)
      window.removeEventListener('resize', updateKeyboardState)
      setKeyboardOpen(false)
    }
  }, [])

  return (
    <div className="h-full min-h-0 w-full max-w-none min-w-0">
      <div className="relative h-full min-h-0 w-full min-w-0 overflow-hidden bg-[#F5F5F7] dark:bg-black">
          {fixedHeader && <div ref={fixedHeaderRef} data-pocket-fixed-header className="absolute inset-x-0 mx-auto w-[calc(100%-2rem)] max-w-[430px] pt-4 pb-1" style={{top: headerHeight > 0 ? headerHeight : 'var(--pocket-safe-top)'}}>{fixedHeader}</div>}
          <div
            data-pocket-scroller
            data-pocket-fixed-page={fixedPage || undefined}
            data-pocket-keyboard={keyboardOpen || inputFocused || undefined}
            ref={scrollerRef}
            onScroll={rememberScroll}
            onTouchStart={startPull}
            onTouchMove={movePull}
            onTouchEnd={finishPull}
            onTouchCancel={cancelPull}
            className="absolute inset-x-0 bottom-0 overflow-x-hidden overflow-y-auto overscroll-y-none [scrollbar-color:rgba(148,163,184,0.35)_transparent] [scrollbar-width:thin]"
            style={{
              overflowY: fixedPage ? 'hidden' : undefined,
              top: `calc(${headerHeight > 0 ? `${headerHeight}px` : 'var(--pocket-safe-top)'} + ${fixedHeaderHeight}px)`,
              scrollPaddingTop: 16,
              scrollPaddingBottom: hideNavigation ? 'var(--pocket-bottom-clearance)' : 'calc(7.5rem + var(--pocket-safe-bottom))',
            }}
          >
            {refreshEnabled && <div data-pocket-refresh-indicator role="status" aria-label={refreshing ? 'Refreshing Pocket' : pullDistance >= REFRESH_THRESHOLD ? 'Release to refresh' : 'Pull to refresh'} aria-hidden={!refreshEnabled || (!refreshing && (!refreshEligible.current || pullDistance < REFRESH_REVEAL_THRESHOLD))} className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center" style={{ opacity: refreshEnabled && (refreshing || (refreshEligible.current && pullDistance >= REFRESH_REVEAL_THRESHOLD)) ? 1 : 0, transform: `translateY(${pullDistance - 48}px)`, transition: pullDragging ? 'none' : 'transform 200ms ease-out, opacity 150ms ease-out' }}>
              <PocketRefreshIndicator refreshing={refreshing} progress={pullDistance / REFRESH_THRESHOLD}/>
            </div>}
            <div
              key={contentKey??locationKey}
              data-pocket-page-content
              data-dragging={pullDragging || undefined}
              className={`pocket-boundary-content mx-auto w-[calc(100%-2rem)] max-w-[430px] space-y-5 pb-[calc(7.5rem+var(--pocket-safe-bottom))] ${navigationType==='PUSH' && state?.pocketRailTransition ? 'pocket-mode-content' : ''}`}
              style={{
                // A short pull stretches gently; a deliberate refresh returns content home.
                transform: `translate3d(0, ${refreshing ? 0 : pullDistance > 0 && refreshEnabled && refreshEligible.current ? Math.min(pullDistance, 24) * Math.max(0, 1 - Math.max(0, pullDistance - 24) / (REFRESH_REVEAL_THRESHOLD - 24)) : pullDistance}px, 0)`,
                minHeight: fixedPage || compactFlow ? 0 : fixedHeader ? '100%' : `calc(100dvh - ${headerHeight}px)`,
                height: fixedPage ? '100%' : undefined,
                display: fixedPage ? 'flex' : undefined,
                flexDirection: fixedPage ? 'column' : undefined,
                gap: fixedPage ? 12 : undefined,
                paddingBottom: hideNavigation || (fixedPage && (keyboardOpen || inputFocused)) ? 'var(--pocket-bottom-clearance)' : fixedPage ? 'calc(5rem + var(--pocket-safe-bottom))' : undefined,
                paddingTop: 16,
              }}
            >
              {refreshMessage && <p role="status" className="text-center text-xs text-gray-500 dark:text-gray-400">{refreshMessage}</p>}
              {children}
            </div>
          </div>

          <PocketKycPrompt />
          {!hideNavigation && <PocketBottomNav rail={rail} active={active} disabled={navigationDisabled} keyboardOpen={keyboardOpen || inputFocused} onSelect={onSelect} />}
      </div>
    </div>
  )
}
