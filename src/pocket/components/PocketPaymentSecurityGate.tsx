import {saveCheckoutPinReset,clearCheckoutPinReset} from '../lib/pocketCheckoutPinReset'
import { useNavigate } from 'react-router-dom'
import usePocketIdentity from '../hooks/usePocketIdentity'
import { beginPocketPaymentPinReset, checkPocketPaymentPinReset } from '../api/pocketPaymentSecurityClient'
import { resetPocketSessionSplash } from '../hooks/usePocketSessionSplash'
import { unregisterPocketPushDevice } from '../lib/pocketPushPreference'
import { disablePocketQuickApproval } from '../lib/pocketQuickApproval'
import { deletePocketSecureWalletSession } from '../lib/pocketSecureWalletSession'
import { clearPocketAccountOperationState } from '../lib/pocketAccountState'
import { POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Lock, Loader2 } from './PocketIcons'
import { readPocketPaymentSecurity, updatePocketPaymentSecurity, verifyPocketPaymentPin } from '../api/pocketPaymentSecurityClient'
import { POCKET_PAYMENT_APPROVAL_DISMISSED_EVENT, POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT, POCKET_PAYMENT_APPROVAL_EVENT, setPocketPaymentApproval, pocketApprovalCancelled } from '../lib/pocketPaymentApproval'
import { disablePocketPaymentBiometrics, enablePocketPaymentBiometrics, pocketPaymentBiometricsAvailable, pocketPaymentBiometricsConfigured, pocketPaymentBiometricsEnabled, readPocketPinWithBiometrics } from '../lib/pocketPaymentBiometrics'
import PocketBottomSheet from './PocketBottomSheet'

export const POCKET_PIN_RESET_KEY = 'pocket:payment-pin:reset-after-login:v1'
const PAYMENT_SECURITY_CONFIGURED_PREFIX = 'pocket:payment-security:configured:v1:'
type PendingApproval = { purpose?:'settings'; isActive?(): boolean; resolve(): void; reject(reason?: unknown): void }

function PocketSecuritySurface({ children }: { children: ReactNode; scroll?: boolean }) {
  return <PocketBottomSheet title="Pocket security" onClose={() => {}} dismissible={false} layer={90}><div className="flex justify-center">{children}</div></PocketBottomSheet>
}

function configuredKey(email: string) { return PAYMENT_SECURITY_CONFIGURED_PREFIX + email.trim().toLowerCase() }
function initialSecurityState(email: string): 'loading' | 'ready' {
  try {
    const configured = localStorage.getItem(configuredKey(email)) === 'true'
    const resetPending = Boolean(localStorage.getItem(POCKET_PIN_RESET_KEY))
    return configured && !resetPending ? 'ready' : 'loading'
  } catch {
    return 'loading'
  }
}
function pendingResetToken() {
  const token = localStorage.getItem(POCKET_PIN_RESET_KEY) ?? ''
  if (token === 'true') {
    localStorage.removeItem(POCKET_PIN_RESET_KEY)
    return ''
  }
  return token
}

function PinFields({ pin, confirm, onPin, onConfirm, disabled }: { pin: string; confirm: string; onPin(value: string): void; onConfirm(value: string): void; disabled: boolean }) {
  const field = 'min-h-12 w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 text-center text-lg font-black tracking-[0.35em] outline-none  dark:border-[#262626] dark:bg-[#121212]'
  return <div className='mt-6 space-y-3'>
    <input value={pin} onChange={event => onPin(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode='numeric' type='password' autoComplete='new-password' placeholder='Four-digit PIN' aria-label='New Pocket PIN' disabled={disabled} className={field} />
    <input value={confirm} onChange={event => onConfirm(event.target.value.replace(/\D/g, '').slice(0, 4))} inputMode='numeric' type='password' autoComplete='new-password' placeholder='Confirm PIN' aria-label='Confirm Pocket PIN' disabled={disabled} className={field} />
  </div>
}

function PaymentPinSlots({ value, focused, length }: { value: string; focused: boolean; length: number }) {
  return <div className='flex justify-center gap-2' aria-hidden='true'>
    {Array.from({ length }, (_, index) => {
      const filled = index < value.length
      const active = focused && index === value.length
      return <span key={index} className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-[background-color,border-color,box-shadow] ${filled ? 'border-gray-950 bg-gray-950 text-white dark:border-white dark:bg-white dark:text-gray-950' : active ? 'border-blue-600 bg-gray-50 ring-2 ring-blue-500/15 dark:bg-[#121212]' : 'border-gray-200 bg-gray-50 dark:border-[#262626] dark:bg-[#121212]'}`}>
        {filled && <span className='h-2 w-2 rounded-full bg-current' />}
      </span>
    })}
  </div>
}

export default function PocketPaymentSecurityGate({ email, getAccessToken, onInitialStateResolved, loadingFallback, resetReturnPath, children }: { email: string; getAccessToken(): Promise<string | null>; onInitialStateResolved?(): void; loadingFallback?: ReactNode; resetReturnPath?: string; children: ReactNode }) {
  const navigate = useNavigate()
  const { logout } = usePocketIdentity()
  const [pinLength, setPinLength] = useState(()=>Number(localStorage.getItem(configuredKey(email)+':length')) === 4 ? 4 : 6)
  const [state, setState] = useState<'loading' | 'error' | 'setup' | 'offer' | 'ready' | 'reset-required'>(() => initialSecurityState(email))
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [resetting, setResetting] = useState(false)
  const [pin, setPin] = useState('')
  const [confirm, setConfirm] = useState('')
  const [setupPin, setSetupPin] = useState('')
  const [existingPin, setExistingPin] = useState('')
  const [approvalPin, setApprovalPin] = useState('')
  const [approvalOpen, setApprovalOpen] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [approvalFocused, setApprovalFocused] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [biometricsAvailable, setBiometricsAvailable] = useState(false)
  const pending = useRef<PendingApproval | null>(null)

  useEffect(() => {
    let active = true
    setState(initialSecurityState(email))
    void Promise.all([readPocketPaymentSecurity(getAccessToken), pocketPaymentBiometricsAvailable()])
      .then(async ([security, available]) => {
        if (!active) return
        setPinLength(security.pinLength)
        localStorage.setItem(configuredKey(email)+':length', String(security.pinLength))
        const resetToken=pendingResetToken()
        const reset = Boolean(resetToken)
        if(reset && security.configured){
          const eligibility=await checkPocketPaymentPinReset(getAccessToken,resetToken)
          if(!active)return
          if(!eligibility.eligible){setError(eligibility.error);setState('reset-required');return}
        }
        if (security.configured) localStorage.setItem(configuredKey(email), 'true')
        else localStorage.removeItem(configuredKey(email))
        setResetting(reset && security.configured)
        setBiometricsAvailable(available)
        setState(!security.configured || reset ? 'setup' : available && !pocketPaymentBiometricsConfigured() ? 'offer' : 'ready')
      })
      .catch(() => {
        if (!active) return
        const configuredOnThisDevice = localStorage.getItem(configuredKey(email)) === 'true'
        const reset = Boolean(pendingResetToken())
        if (configuredOnThisDevice && !reset) {
          // Opening the app may use the last verified non-secret configuration.
          // Every payment still verifies its PIN/biometric approval with the
          // server, so an outage cannot authorize a transaction.
          setState('ready')
          return
        }
        setError('Pocket could not prepare payment security. Check your connection and try again.')
        setState('error')
      })
    return () => { active = false }
  }, [email, getAccessToken, loadAttempt])

  useEffect(() => {
    if (state !== 'loading') onInitialStateResolved?.()
  }, [onInitialStateResolved, state])

  useEffect(() => {
    const request = (raw: Event) => {
      const detail = (raw as CustomEvent<PendingApproval>).detail
      if (!detail || pending.current) return detail?.reject(new Error('Another confirmation is already open.'))
      pending.current = detail
      setApprovalPin('')
      setApprovalOpen(false)
      setError('')
      const fallback = () => { if (pending.current === detail && detail.isActive?.() !== false) setApprovalOpen(true) }
      if (!pocketPaymentBiometricsEnabled()) return fallback()
      setBusy(true)
      void readPocketPinWithBiometrics(email, detail.purpose)
        .then(value => value ? verifyPocketPaymentPin(getAccessToken, value) : Promise.reject(new Error('Use your Pocket PIN.')))
        .then(result => {
          if (pending.current !== detail || detail.isActive?.() === false) return
          setPocketPaymentApproval(result.approvalToken, result.expiresAt, result.authorization)
          pending.current?.resolve()
          pending.current = null
          setApprovalOpen(false)
        })
        .catch(fallback)
        .finally(() => setBusy(false))
    }
    const dismiss = (event: Event) => {
      if (pending.current !== (event as CustomEvent<PendingApproval>).detail) return
      pending.current = null; setApprovalPin(''); setApprovalOpen(false); setBusy(false); setError('')
    }
    window.addEventListener(POCKET_PAYMENT_APPROVAL_EVENT, request)
    window.addEventListener(POCKET_PAYMENT_APPROVAL_DISMISSED_EVENT, dismiss)
    return () => {
      window.removeEventListener(POCKET_PAYMENT_APPROVAL_EVENT, request)
      window.removeEventListener(POCKET_PAYMENT_APPROVAL_DISMISSED_EVENT, dismiss)
      pending.current?.reject(pocketApprovalCancelled(pending.current?.purpose)); pending.current = null
    }
  }, [email, getAccessToken])

  useEffect(()=>{const changed=()=>setLoadAttempt(value=>value+1);window.addEventListener('pocket:pin-changed',changed);return ()=>window.removeEventListener('pocket:pin-changed',changed)},[])

  const savePin = async () => {
    if (!/^\d{4}$/.test(pin)) return setError('Create a four-digit Pocket PIN.')
    if (pin !== confirm) return setError('The PINs do not match.')
    setBusy(true); setError('')
    try {
      const resetToken = pendingResetToken()
      await updatePocketPaymentSecurity(getAccessToken, resetting ? { action: 'reset', pin, resetToken } : { action: 'setup', pin })
      localStorage.setItem(configuredKey(email), 'true')
      localStorage.removeItem(POCKET_PIN_RESET_KEY)
      clearCheckoutPinReset()
      setPinLength(4); localStorage.setItem(configuredKey(email)+':length','4')
      setSetupPin(pin); setPin(''); setConfirm('')
      setState(biometricsAvailable ? 'offer' : 'ready')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Pocket PIN was not saved.'); if((reason as {code?:string})?.code==='PIN_RESET_REAUTH_REQUIRED'){setPin('');setConfirm('');setState('reset-required')} }
    finally { setBusy(false) }
  }

  const approveWithPin = async () => {
    const approval = pending.current
    if (!approval || approval.isActive?.() === false) return
    const value = approvalPin.trim()
    if (!/^(?:\d{4}|\d{6})$/.test(value)) return setError('Enter your Pocket PIN.')
    setBusy(true); setError('')
    try {
      const result = await verifyPocketPaymentPin(getAccessToken, value)
      if (pending.current !== approval || approval.isActive?.() === false) return
      setPocketPaymentApproval(result.approvalToken, result.expiresAt, result.authorization)
      pending.current?.resolve(); pending.current = null; setApprovalPin(''); setApprovalOpen(false)
    } catch (reason) { if (pending.current === approval && approval.isActive?.() !== false) setError(reason instanceof Error ? reason.message : approval.purpose==='settings'?'Confirmation failed.':'Payment approval failed.') }
    finally { setBusy(false) }
  }

  const turnOnBiometrics = async () => {
    const value = setupPin || existingPin.trim()
    if (!/^(?:\d{4}|\d{6})$/.test(value)) return setError('Enter your Pocket PIN.')
    setBusy(true); setError('')
    try {
      if (!setupPin) await verifyPocketPaymentPin(getAccessToken, value)
      await enablePocketPaymentBiometrics(email, value)
      setExistingPin('')
      setSetupPin('')
      setState('ready')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Biometrics were not enabled.') }
    finally { setBusy(false) }
  }

  const cancelApproval = () => {
    pending.current?.reject(pocketApprovalCancelled(pending.current?.purpose))
    pending.current = null; setApprovalPin(''); setApprovalOpen(false); setError('')
    window.dispatchEvent(new Event(POCKET_PAYMENT_APPROVAL_CANCELLED_EVENT))
  }

  const retryBiometric = async () => {
    if (busy || !pending.current) return
    const approval = pending.current
    setApprovalOpen(false); setBusy(true); setError('')
    try {
      const value = await readPocketPinWithBiometrics(email, approval.purpose)
      if (!value) throw new Error('Use your Pocket PIN.')
      const result = await verifyPocketPaymentPin(getAccessToken, value)
      if (pending.current !== approval || approval.isActive?.() === false) return
      setPocketPaymentApproval(result.approvalToken, result.expiresAt, result.authorization)
      pending.current?.resolve(); pending.current = null; setApprovalPin('')
    } catch { if (pending.current === approval && approval.isActive?.() !== false) setApprovalOpen(true) }
    finally { setBusy(false) }
  }
  const forgotPin = async () => {
    if (busy) return
    setBusy(true); setError('')
    try {
      const reset = await beginPocketPaymentPinReset(getAccessToken)
      localStorage.setItem(POCKET_PIN_RESET_KEY, reset.resetToken)
      if(resetReturnPath)saveCheckoutPinReset({email,path:resetReturnPath,expiresAt:reset.expiresAt})
      resetPocketSessionSplash()
      await unregisterPocketPushDevice(getAccessToken).catch(()=>false)
      await Promise.all([disablePocketPaymentBiometrics(email), disablePocketQuickApproval(email), deletePocketSecureWalletSession(email)])
      cancelApproval(); clearPocketAccountOperationState()
      await logout(); navigate(resetReturnPath || POCKET_BASE_PATH || POCKET_ROUTES.root)
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'PIN reset could not start.') }
    finally { setBusy(false) }
  }

  if(state==='reset-required')return <PocketSecuritySurface><section className='w-full py-3 text-center'>
    <h1 className='text-xl font-black'>Verify email to reset your PIN</h1>
    <p className='mt-2 text-sm leading-6 text-gray-500'>This reset needs fresh email verification. Your PIN has not changed.</p>
    {error&&<p role='alert' className='mt-3 text-sm text-red-500'>{error}</p>}
    <button type='button' disabled={busy} onClick={()=>void forgotPin()} className='pocket-cta-primary mt-5 w-full'>{busy?'Preparing reset...':'Send a new email code'}</button>
  </section></PocketSecuritySurface>
  if (state === 'loading') return loadingFallback ?? <PocketSecuritySurface><Loader2 className='h-6 w-6 animate-spin text-blue-600' /></PocketSecuritySurface>
  if (state === 'error') return <PocketSecuritySurface>
    <section className='w-full py-3 text-center'>
      <h1 className='text-xl font-black'>Payment security needs attention</h1>
      <p className='mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400'>{error}</p>
      <button type='button' onClick={() => { setError(''); setState('loading'); setLoadAttempt(value => value + 1) }} className='pocket-cta-primary mt-5 w-full'>Try again</button>
    </section>
  </PocketSecuritySurface>
  if (state === 'setup') return <PocketSecuritySurface scroll>
    <section className='w-full py-3 text-center'>
      <span className='mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-400/10'><Lock className='h-6 w-6' /></span>
      <h1 className='mt-5 text-xl font-black'>{resetting ? 'Reset Pocket PIN' : 'Create your Pocket PIN'}</h1>
      <p className='mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400'>{resetting ? 'Your sign-in was verified. Choose a new PIN for payments.' : 'Use this four-digit PIN whenever fingerprint or face approval is unavailable.'}</p>
      <PinFields pin={pin} confirm={confirm} onPin={setPin} onConfirm={setConfirm} disabled={busy} />
      {error && <p className='mt-3 text-xs font-semibold text-red-500'>{error}</p>}
      <button type='button' onClick={() => void savePin()} disabled={busy || pin.length !== 4 || confirm.length !== 4} className='pocket-cta-primary mt-5 w-full'>{busy ? 'Saving PIN…' : 'Continue'}</button>
    </section>
  </PocketSecuritySurface>
  if (state === 'offer') return <PocketSecuritySurface scroll>
    <section className='w-full py-3 text-center'>
      <span className='mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-blue-50 text-blue-600 dark:bg-blue-400/10'><Lock className='h-6 w-6' /></span>
      <h1 className='mt-5 text-xl font-black'>Faster payment approval</h1><p className='mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400'>{setupPin ? 'Use fingerprint or face first. Your Pocket PIN remains available as fallback.' : 'Confirm your Pocket PIN once, then use fingerprint or face for payments on this phone.'}</p>
      {!setupPin && <input autoFocus value={existingPin} onChange={event => setExistingPin(event.target.value.replace(/\D/g, '').slice(0, 6))} onKeyDown={event => { if (event.key === 'Enter') void turnOnBiometrics() }} inputMode='numeric' type='password' autoComplete='current-password' placeholder='Pocket PIN' aria-label='Pocket PIN' disabled={busy} className='mt-6 min-h-14 w-full rounded-2xl border border-gray-200 bg-gray-50 px-4 text-center text-xl font-black tracking-[0.35em] outline-none  dark:border-[#262626] dark:bg-[#121212]' />}
      {error && <p className='mt-3 text-xs font-semibold text-red-500'>{error}</p>}
      <button type='button' disabled={busy || (!setupPin && existingPin.length !== pinLength)} onClick={() => void turnOnBiometrics()} className='pocket-cta-primary mt-6 w-full'>{busy ? 'Turning on…' : setupPin ? 'Use fingerprint or face' : 'Verify PIN and enable'}</button>
      <button type='button' disabled={busy} onClick={() => { setBusy(true); setError(''); void disablePocketPaymentBiometrics(email).then(() => setState('ready')).catch(() => setError('Pocket could not save this choice. Try again.')).finally(() => setBusy(false)) }} className='mt-2 min-h-12 w-full text-sm font-bold text-gray-500 dark:text-gray-400'>Use PIN only</button>
    </section>
  </PocketSecuritySurface>

  return <>{children}{pending.current && approvalOpen && <PocketBottomSheet title={resetConfirmOpen?'Reset Pocket PIN?':'Enter Pocket PIN'} showCloseButton onClose={resetConfirmOpen?()=>setResetConfirmOpen(false):cancelApproval} dismissible={!busy} dismissOnBackdrop={false} layer={90}>
    {resetConfirmOpen?<section className='pb-1 pt-2 text-center'>
      <p className='text-sm leading-6 text-gray-600 dark:text-gray-300'>You’ll be signed out and asked to verify your email again. Your PIN will only change after you complete the reset.</p>
      {error&&<p role='alert' className='mt-3 text-xs font-semibold text-red-500'>{error}</p>}
      <button type='button' disabled={busy} onClick={()=>setResetConfirmOpen(false)} className='pocket-cta-secondary mt-5 w-full'>Keep entering PIN</button>
      <button type='button' disabled={busy} onClick={()=>void forgotPin()} className='mt-3 min-h-11 w-full text-sm font-semibold text-red-600 dark:text-red-300'>{busy?'Preparing reset…':'Reset PIN and sign out'}</button>
    </section>:<section className='pb-1 pt-2 text-center'>
      <p className='text-xs text-gray-500 dark:text-gray-400'>{pending.current.purpose==='settings'?'Enter your PIN to save changes.':'Enter your PIN to approve.'}</p>
      <div className='relative mx-auto mt-4 w-fit' onClick={() => document.getElementById('pocket-payment-pin')?.focus()}>
        <PaymentPinSlots value={approvalPin} focused={approvalFocused} length={pinLength} />
        <input id='pocket-payment-pin' autoFocus value={approvalPin} onFocus={() => setApprovalFocused(true)} onBlur={() => setApprovalFocused(false)} onChange={event => setApprovalPin(event.target.value.replace(/\D/g, '').slice(0, pinLength))} onKeyDown={event => { if (event.key === 'Enter') void approveWithPin() }} inputMode='numeric' type='password' autoComplete='current-password' aria-label={pinLength+'-digit Pocket PIN'} disabled={busy} className='absolute inset-0 h-full w-full cursor-text opacity-[0.01]' />
      </div>
      <button type='button' disabled={busy} onClick={()=>{setError('');setResetConfirmOpen(true)}} className='mt-3 block min-h-9 w-full text-xs text-gray-500 dark:text-gray-400'>Forgot PIN?</button>
      {pocketPaymentBiometricsEnabled() && <button type='button' disabled={busy} onClick={()=>void retryBiometric()} className='block min-h-9 w-full text-xs font-semibold'>Use biometric</button>}
      {error && <p className='mt-3 text-xs font-semibold text-red-500'>{error}</p>}
      <button type='button' onClick={() => void approveWithPin()} disabled={busy || approvalPin.trim().length !== pinLength} className='pocket-cta-primary mt-4 w-full'>{busy ? 'Confirming…' : 'Confirm'}</button>
    </section>}
  </PocketBottomSheet>}</>
}
