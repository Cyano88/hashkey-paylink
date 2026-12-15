import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X, ArrowLeft } from './PocketIcons'
import { POCKET_NATIVE_BACK_EVENT } from '../lib/pocketNativeBack'
import { isPocketNativeRuntime } from '../lib/pocketRoutes'

export const PocketSheetLayerOffset = createContext(0)

// Reference counts keep nested sheets from unlocking the page underneath each other.
const backgroundLocks = new WeakMap<HTMLElement, { count: number; overflow: string; top: number }>()
function lockBackgroundScroll() {
  const scrollers = [document.body, ...Array.from(document.querySelectorAll<HTMLElement>('[data-pocket-scroller]'))]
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

export default function PocketBottomSheet({ title, onClose, onBack, quietBackdrop = false, backdropTitle = "Review payment", children, dismissible = true, showCloseButton = dismissible, dismissOnBackdrop = true, swipeToClose = false, layer = 85, headerLabel, fullScreen = false, desktopCentered = !isPocketNativeRuntime(), fixedHeight, maxHeight }: { swipeToClose?: boolean; maxHeight?: string; fixedHeight?: string; fullScreen?: boolean; desktopCentered?: boolean; headerLabel?: ReactNode; title: string; quietBackdrop?: boolean; backdropTitle?: string; onBack?: () => void; onClose: () => void; children: ReactNode; dismissible?: boolean; showCloseButton?: boolean; dismissOnBackdrop?: boolean; layer?:number }) {
  const layerOffset = useContext(PocketSheetLayerOffset)
  const cashReview = title === 'Confirm top-up' && !fullScreen
  const bankReview = swipeToClose && title === 'Confirm payment' && !fullScreen
  const allowSwipe = dismissible && (swipeToClose || cashReview)
  const root = useRef<HTMLDivElement>(null)
  const close = useRef(onBack || onClose)
  const canDismiss = useRef(dismissible)
  close.current = onBack || onClose
  canDismiss.current = dismissible
  useLayoutEffect(() => {
    const sheet=root.current
    if(!allowSwipe||!sheet)return
    let start:{x:number;y:number}|null=null
    let distance=0
    const reset=()=>{
      start=null
      distance=0
      sheet.style.removeProperty('transform')
    }
    const begin=(event:TouchEvent)=>{
      reset()
      const target=event.target
      if(event.touches.length!==1||!(target instanceof Element)||target.closest('button,input,a,select,textarea'))return
      const list=target.closest('[data-sheet-scroll]')
      if(list&&list.scrollTop>1)return
      if(sheet.scrollTop>1&&!sheet.firstElementChild?.contains(target))return
      start={x:event.touches[0].clientX,y:event.touches[0].clientY}
    }
    const move=(event:TouchEvent)=>{
      if(!start)return
      if(event.touches.length!==1){reset();return}
      const dy=event.touches[0].clientY-start.y
      const dx=Math.abs(event.touches[0].clientX-start.x)
      if(!distance&&Math.max(dx,Math.abs(dy))<7)return
      if(!distance&&(dy<=0||dx>dy)){reset();return}
      if(!event.cancelable){reset();return}
      event.preventDefault()
      distance=Math.max(0,dy)
      sheet.style.transform='translateY('+distance+'px)'
    }
    const end=()=>{
      const dismiss=distance>=Math.min(88,sheet.offsetHeight*0.25)
      reset()
      if(dismiss&&canDismiss.current)close.current()
    }
    sheet.addEventListener('touchstart',begin,{passive:true})
    sheet.addEventListener('touchmove',move,{passive:false})
    sheet.addEventListener('touchend',end)
    sheet.addEventListener('touchcancel',reset)
    return ()=>{
      reset()
      sheet.removeEventListener('touchstart',begin)
      sheet.removeEventListener('touchmove',move)
      sheet.removeEventListener('touchend',end)
      sheet.removeEventListener('touchcancel',reset)
    }
  },[allowSwipe,cashReview,bankReview])
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null


    const unlockBackground = lockBackgroundScroll()
    if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true })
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
      if (!first) { event.preventDefault(); root.current?.focus({ preventScroll: true }); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === root.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === root.current)) { event.preventDefault(); first.focus() }
    }
    window.addEventListener(POCKET_NATIVE_BACK_EVENT, back)
    document.addEventListener('keydown', key)
    return () => {
      window.removeEventListener(POCKET_NATIVE_BACK_EVENT, back)
      document.removeEventListener('keydown', key)

      unlockBackground()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  return createPortal(<div onTouchStart={event => event.stopPropagation()} onTouchMove={event => event.stopPropagation()} onTouchEnd={event => event.stopPropagation()} onTouchCancel={event => event.stopPropagation()} onWheel={event => event.stopPropagation()} style={{zIndex:layer + layerOffset}} className={`${fullScreen ? "pocket-fullscreen-checkout" : ""} fixed inset-0 z-[85] flex items-end justify-center ${quietBackdrop ? 'bg-[#959596] dark:bg-black' : 'bg-black/40'} px-0 pt-[max(1rem,var(--pocket-safe-top))] ${desktopCentered ? 'sm:items-center sm:p-6' : ''}`} onClick={event => { if (event.target === event.currentTarget && dismissible && dismissOnBackdrop) onClose() }}>
    {quietBackdrop&&<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[calc(var(--pocket-safe-top)+1rem)] flex h-12 items-center justify-center text-sm font-black text-gray-950 dark:text-white">{backdropTitle}</div>}
    <div data-pocket-sheet data-cash-review={cashReview||bankReview||undefined} style={{maxHeight: `min(${maxHeight || '90dvh'}, 90dvh, calc(100dvh - max(1rem, var(--pocket-safe-top, 0px))))`, fontFamily: 'inherit', ...(fixedHeight ? {height: fixedHeight} : {})}} ref={root} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} className={`pocket-sheet-surface relative overscroll-y-contain max-h-[90dvh] w-full max-w-lg ${fixedHeight || maxHeight ? 'flex flex-col overflow-hidden' : 'overflow-y-auto'} rounded-t-[28px] border border-gray-100 bg-white px-5 pb-[var(--pocket-bottom-clearance)] pt-4 text-gray-950 outline-none dark:border-[#262626] dark:bg-black dark:text-white ${desktopCentered ? 'sm:rounded-[28px] sm:p-6' : ''}`}>
      {!fullScreen && (headerLabel ? <div data-pocket-sheet-header className="relative mb-4 flex h-5 shrink-0 items-center justify-center">
        <div aria-hidden="true" className="h-1 w-8 rounded-full bg-gray-200 dark:bg-gray-700" />
        <p className="absolute right-0 max-w-[42%] truncate text-right text-xs font-semibold text-gray-500 dark:text-gray-400">{headerLabel}</p>
      </div> : <div aria-hidden="true" className="mx-auto mb-6 h-1 w-8 shrink-0 rounded-full bg-gray-200 dark:bg-gray-700" />)}
      {onBack && <button type="button" aria-label="Back" disabled={!dismissible} onClick={onBack} className="absolute left-3 top-3 flex disabled:opacity-40 h-11 w-11 items-center justify-center rounded-full"><ArrowLeft className="h-5 w-5" /></button>}
      {cashReview && dismissible && <button type="button" className="sr-only focus:not-sr-only" onClick={onClose}>Close top-up review</button>}
      {showCloseButton && !cashReview && <button type="button" aria-label="Close" disabled={!dismissible} onClick={onClose} className="absolute right-3 top-3 flex disabled:opacity-40 h-11 w-11 items-center justify-center rounded-full"><X className="h-5 w-5" /></button>}
      {children}
    </div>
  </div>, document.body)
}
