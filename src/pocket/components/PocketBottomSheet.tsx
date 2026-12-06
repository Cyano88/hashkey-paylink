import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, ArrowLeft } from './PocketIcons'
import { POCKET_NATIVE_BACK_EVENT } from '../lib/pocketNativeBack'
import { isPocketNativeRuntime } from '../lib/pocketRoutes'

// Reference counts keep nested sheets from unlocking the page underneath each other.
const backgroundLocks = new WeakMap<HTMLElement, { count: number; overflow: string; top: number }>()
function lockBackgroundScroll() {
  const scrollers = Array.from(document.querySelectorAll<HTMLElement>('[data-pocket-scroller]'))
  for (const element of scrollers) {
    const existing = backgroundLocks.get(element)
    if (existing) { existing.count++; continue }
    backgroundLocks.set(element, { count: 1, overflow: element.style.overflowY, top: element.scrollTop })
    element.style.overflowY = 'hidden'
  }
  return () => {
    for (const element of scrollers) {
      const lock = backgroundLocks.get(element)
      if (!lock || --lock.count > 0) continue
      element.style.overflowY = lock.overflow
      element.scrollTop = lock.top
      backgroundLocks.delete(element)
    }
  }
}

export default function PocketBottomSheet({ title, onClose, onBack, quietBackdrop = false, children, dismissible = true, showCloseButton = dismissible, dismissOnBackdrop = true, layer = 85, headerLabel, headerIcon, fullScreen = false, desktopCentered = !isPocketNativeRuntime(), fixedHeight }: { fixedHeight?: string; fullScreen?: boolean; desktopCentered?: boolean; headerLabel?: string; headerIcon?: ReactNode; title: string; quietBackdrop?: boolean; onBack?: () => void; onClose: () => void; children: ReactNode; dismissible?: boolean; showCloseButton?: boolean; dismissOnBackdrop?: boolean; layer?:number }) {
  const root = useRef<HTMLDivElement>(null)
  const close = useRef(onBack || onClose)
  const canDismiss = useRef(dismissible)
  close.current = onBack || onClose
  canDismiss.current = dismissible
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const unlockBackground = lockBackgroundScroll()
    if (!root.current?.contains(document.activeElement)) root.current?.focus()
    const topmost = () => { const dialogs = document.querySelectorAll('[role="dialog"]'); return dialogs[dialogs.length - 1] === root.current }
    const back = (event: Event) => {
      if (!topmost() || event.defaultPrevented) return
      event.preventDefault()
      if (canDismiss.current) close.current()
    }
    const key = (event: KeyboardEvent) => {
      if (!topmost()) return
      if (event.key === 'Escape') back(event)
      if (event.key !== 'Tab') return
      const nodes = Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') ?? []).filter(node => node.getClientRects().length)
      const first = nodes[0], last = nodes[nodes.length - 1]
      if (!first) { event.preventDefault(); root.current?.focus(); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === root.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === root.current)) { event.preventDefault(); first.focus() }
    }
    window.addEventListener(POCKET_NATIVE_BACK_EVENT, back)
    document.addEventListener('keydown', key)
    return () => {
      window.removeEventListener(POCKET_NATIVE_BACK_EVENT, back)
      document.removeEventListener('keydown', key)
      document.body.style.overflow = overflow
      unlockBackground()
      if (previous?.isConnected) previous.focus()
    }
  }, [])
  return createPortal(<div onTouchStart={event => event.stopPropagation()} onTouchMove={event => event.stopPropagation()} onTouchEnd={event => event.stopPropagation()} onTouchCancel={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} style={{zIndex:layer}} className={`${fullScreen ? "pocket-fullscreen-checkout" : ""} fixed inset-0 z-[85] flex items-end justify-center ${quietBackdrop ? 'bg-[#959596] dark:bg-black' : 'bg-black/40'} px-0 pt-[max(1rem,var(--pocket-safe-top))] ${desktopCentered ? 'sm:items-center sm:p-6' : ''}`} onClick={event => { if (event.target === event.currentTarget && dismissible && dismissOnBackdrop) onClose() }}>
    {quietBackdrop&&<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[calc(var(--pocket-safe-top)+1rem)] flex h-12 items-center justify-center text-sm font-black text-gray-950 dark:text-white">Review payment</div>}
    <div data-pocket-sheet style={{maxHeight: 'min(90dvh, calc(100dvh - max(1rem, var(--pocket-safe-top, 0px))))', fontFamily: 'inherit', ...(fixedHeight ? {height: fixedHeight} : {})}} ref={root} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className={`pocket-sheet-surface relative overscroll-y-contain max-h-[90dvh] w-full max-w-lg ${fixedHeight ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'} rounded-t-[28px] border border-gray-100 bg-white px-5 pb-[max(1.5rem,var(--pocket-safe-bottom))] pt-4 text-gray-950 outline-none dark:border-[#262626] dark:bg-black dark:text-white ${desktopCentered ? 'sm:rounded-[28px] sm:p-6' : ''}`}>
      {!fullScreen && (headerLabel ? <div data-pocket-sheet-header className="relative mb-4 flex h-5 shrink-0 items-center justify-center">
        <div aria-hidden="true" className="h-1 w-8 rounded-full bg-gray-200 dark:bg-gray-700" />
        <span className="absolute right-0 flex max-w-[60%] items-center gap-1.5 truncate text-right text-xs font-semibold text-gray-500 dark:text-gray-400">{headerIcon&&<span className="shrink-0">{headerIcon}</span>}<span className="truncate">{headerLabel}</span></span>
      </div> : <div aria-hidden="true" className="mx-auto mb-6 h-1 w-8 shrink-0 rounded-full bg-gray-200 dark:bg-gray-700" />)}
      {onBack && <button type="button" aria-label="Back" disabled={!dismissible} onClick={onBack} className="absolute left-3 top-3 flex disabled:opacity-40 h-11 w-11 items-center justify-center rounded-full"><ArrowLeft className="h-5 w-5" /></button>}
      {showCloseButton && <button type="button" aria-label="Close" disabled={!dismissible} onClick={onClose} className="absolute right-3 top-3 flex disabled:opacity-40 h-10 w-10 items-center justify-center rounded-full"><X className="h-5 w-5" /></button>}
      {children}
    </div>
  </div>, document.body)
}
