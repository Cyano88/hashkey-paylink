import PocketCountrySelect from './PocketCountrySelect'
import {PERSONAL_BANK_DAILY_USD} from '../../lib/purchaseLimits'
import VerificationPhoneHandoff from '../../developer/VerificationPhoneHandoff'
import {readPocketCountry,savePocketCountry} from '../lib/pocketCountryPreference'
import PocketSelect from './PocketSelect'
import usePocketLimitDisplay from '../hooks/usePocketLimitDisplay'
import { kycGuidance } from '../lib/kycGuidance'
import { useCallback, useEffect, useRef, useState } from 'react'
import { openSmileFrame } from '../lib/smileFrame'
import usePocketLightSurface from '../hooks/usePocketLightSurface'
import PocketBottomSheet from './PocketBottomSheet'
import { Check, Clock3, Info } from './PocketIcons'
import { protectSmileViewport } from '../lib/smileViewport'
import { pocketApiUrl, POCKET_BASE_PATH, POCKET_ROUTES } from '../lib/pocketRoutes'

type VerificationMethod = 'bvn' | 'nin' | 'government_id' | 'national_id'
type VerificationPolicy = { method?: VerificationMethod; product?: string; country: string; countryName: string; provider: string; idSelection: Record<string, string[]>; consentRequired: Record<string, string[]>; previewBVNMFA: boolean }
type KycState = {paymentLevel?:'none'|'basic'|'advanced';level?:'none'|'basic'|'advanced';basicDailyLimitNgn?:number;advancedDailyLimitNgn?:number|null;basicDailyLimitUsd?:number;advancedDailyLimitUsd?:number; workflow?: { basicMethod?:VerificationMethod; basicPassed?:boolean; bvnPassed: boolean; complete: boolean; needsAdditional: boolean; methods: string[] }; environment: 'sandbox' | 'production'; status: 'not_started' | 'pending' | 'passed' | 'failed' | 'review'; verified: boolean; canResume?: boolean; canChangeMethod?: boolean; canCorrectNames?: boolean; uploadReported?: boolean; failureReason?: string | null; verification?: VerificationPolicy; jobId?: string }
type Session = KycState & { token: string; partnerId: string; callbackUrl: string; partnerParams?: Record<string,string> }
type SmileWindow = Window & { SmileIdentity?: (config: Record<string, unknown>) => void }
const TEMPORARY_ERROR = 'Verification is temporarily unavailable. We will retry automatically.'
function loadSmile() {
  ;(window as SmileWindow).SmileIdentity ??= openSmileFrame
  return Promise.resolve()
}

export default function PocketKycPanel({ getAccessToken, email = '', surface = 'pocket', initialLevel, phoneSessionToken, cashCheckout=false }: { cashCheckout?:boolean; phoneSessionToken?:string; email?:string; surface?:'pocket'|'developer'|'checkout'; initialLevel?:'basic'|'advanced'; getAccessToken: () => Promise<string | null> }) {
  const [country,setCountry]=useState<'NG'|'UG'>(()=>surface==='developer' && ['NG','UG'].includes(new URLSearchParams(window.location.search).get('verificationCountry')||'') ? new URLSearchParams(window.location.search).get('verificationCountry') as 'NG'|'UG' : cashCheckout?'NG':readPocketCountry(email))
  const [checkoutCountrySelected,setCheckoutCountrySelected]=useState(false)
  const [ugandaIdentity,setUgandaIdentity]=useState({fullName:'',idNumber:'',cardNumber:'',dob:''})
  const identityRef=useRef(ugandaIdentity);identityRef.current=ugandaIdentity
  const countryRef=useRef(country);countryRef.current=country
  const limitDisplay = usePocketLimitDisplay(country==='UG'?'UGX':undefined)
  const [phoneOpen, setPhoneOpen] = useState(false)
  const [providerVisible, setProviderVisible] = useState(false)
  usePocketLightSurface(providerVisible)
  const [state, setState] = useState<KycState | null>(null)
  const [submittedSheet, setSubmittedSheet] = useState(false)
  const [busy, setBusy] = useState(false)
  const [additionalMethod, setAdditionalMethod] = useState<'bvn' | 'nin' | 'government_id'>(()=>surface==='developer' && new URLSearchParams(window.location.search).get('verificationMethod')==='government_id'?'government_id':'nin')
  const [selectedLevel,setSelectedLevel]=useState<'basic'|'advanced'>(()=>initialLevel==='advanced'||new URLSearchParams(window.location.search).get('level')==='advanced'?'advanced':'basic')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [autoRetry, setAutoRetry] = useState(true)
  const mounted = useRef(true)
  const inFlight = useRef(false)
  const opening = useRef(false)
  const requestGeneration = useRef(0)
  const supportHref = surface!=='pocket'?'mailto:support@hashpaylink.com':POCKET_BASE_PATH + POCKET_ROUTES.assistant
  const actionClass = surface==='checkout'?'min-h-12 rounded-full bg-gray-950 text-sm font-semibold text-white disabled:opacity-45 dark:bg-white dark:text-gray-950':surface==='developer'?'developer-primary':'pocket-cta-primary'
  const tokenReader = useRef(getAccessToken); tokenReader.current = getAccessToken
  const retryNotBefore = useRef(0)
  const [retryAt, setRetryAt] = useState(0)
  const api = useCallback(async (action: 'status' | 'start' | 'resume' | 'uploaded' | 'correct_names' | 'change_method', jobId?: string, method?: VerificationMethod, submission?: {jobId:string;userId:string}) => {
    if (Date.now() < retryNotBefore.current) throw Object.assign(new Error('Verification is busy. Please wait a moment.'), {retryable:true})
    const token = await tokenReader.current()
    if (!token) throw Object.assign(new Error('Sign in again to continue.'), {retryable:false})
    const response = await fetch(pocketApiUrl('/api/pocket/kyc'), { method: 'POST', cache: 'no-store', headers: { authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...(action==='start'?{country:countryRef.current,...countryRef.current==='UG'?{identity:identityRef.current}:{}}:{}), ...(method ? { method } : {}), ...(jobId ? { jobId } : {}), ...(submission ? {submission} : {}), ...(['start','resume','correct_names'].includes(action) ? { consent: true } : {}) }), signal: AbortSignal.timeout(20000) }).catch(() => { throw new Error(TEMPORARY_ERROR) })
    if (response.status === 429) {
      const header = response.headers.get('Retry-After')
      const seconds = header ? Number(header) : NaN
      const delay = Number.isFinite(seconds) ? seconds * 1000 : header ? Date.parse(header) - Date.now() : 60000
      retryNotBefore.current = Date.now() + Math.max(1000, Number.isFinite(delay) ? delay : 60000)
      if (mounted.current) setRetryAt(retryNotBefore.current)
      throw Object.assign(new Error('Verification is busy. Please wait a moment.'), {retryable:true})
    }
    const data = await response.json().catch(() => null)
    if (!response.ok || data?.ok !== true) {
      const retryable = data?.retryable !== false && (response.status >= 500 || response.status === 429)
      throw Object.assign(new Error(typeof data?.error === 'string' && (response.status < 500 || !retryable) ? data.error : TEMPORARY_ERROR), {retryable})
    }
    if (!['sandbox', 'production'].includes(data.environment) || !['not_started', 'pending', 'passed', 'failed', 'review'].includes(data.status)) throw new Error(TEMPORARY_ERROR)
    return data as Session
  }, [])
  const refresh = useCallback(async () => {
    if (opening.current || inFlight.current || Date.now() < retryNotBefore.current) return
    inFlight.current = true
    const generation = requestGeneration.current
    try { const next = await api('status'); if (mounted.current && generation===requestGeneration.current) { setState(current => current?.jobId === next.jobId && current?.uploadReported && next.status === 'pending' ? { ...next, canResume: false, canChangeMethod: false, uploadReported: true } : next); setError(''); setAutoRetry(true) } }
    catch (reason) { if (mounted.current && generation===requestGeneration.current) { setError(reason instanceof Error ? reason.message : 'Verification could not load.'); setAutoRetry((reason as {retryable?:boolean})?.retryable !== false) } }
    finally { inFlight.current = false }
  }, [api])
  useEffect(() => {
    if (!retryAt) return
    const timer = window.setTimeout(() => { setRetryAt(0); if (autoRetry && !document.hidden) void refresh() }, Math.max(0, retryAt - Date.now()))
    return () => clearTimeout(timer)
  }, [retryAt, autoRetry, refresh])
  useEffect(() => protectSmileViewport(setProviderVisible), [])
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; document.getElementById('smile-identity-hosted-web-integration')?.remove() } }, [refresh])
  useEffect(() => {
    if (error && !autoRetry || ((!state || !['pending', 'review'].includes(state.status)) && !error && !phoneOpen)) return
    const onVisible = () => { if (!document.hidden) void refresh() }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(() => { if (!document.hidden) void refresh() }, state?.status === 'review' ? 60000 : 15000)
    return () => { clearInterval(timer); window.removeEventListener('focus', onVisible); document.removeEventListener('visibilitychange', onVisible) }
  }, [state?.status, error, autoRetry, refresh, phoneOpen])
  const changeMethod = async () => {
    if (busy || opening.current || !state?.canChangeMethod) return
    opening.current=true; requestGeneration.current++; setBusy(true); setError('')
    try { const next=await api('change_method',state.jobId); if(mounted.current){setState(next);setAdditionalMethod('nin');setConsent(false);setSelectedLevel('advanced')} }
    catch(reason){if(mounted.current)setError(reason instanceof Error?reason.message:'Could not change verification method.')}
    finally{opening.current=false;if(mounted.current)setBusy(false)}
  }
  const start = async () => {
    if (cashCheckout&&!state?.jobId&&!checkoutCountrySelected)return
    if (!consent || opening.current || busy || Date.now() < retryNotBefore.current) return
    opening.current=true; requestGeneration.current++; setBusy(true); setError(''); setAutoRetry(true)
    try {
      await loadSmile()
      if (!mounted.current) return
      const session = await api(state?.canCorrectNames ? 'correct_names' : state?.canResume ? 'resume' : 'start', state?.canCorrectNames ? state.jobId : undefined, state?.canResume ? state.verification?.method : (state?.workflow?.basicPassed ?? state?.workflow?.bvnPassed) && selectedLevel==='advanced' ? (selectedAdditionalMethod) : country==='UG'?'national_id':state?.workflow?.basicMethod||'nin')
      if (!mounted.current) return
      if (!session.verification || session.verification.provider !== 'smile') throw new Error(TEMPORARY_ERROR)
      setState(session)
      if(session.verification.method==='national_id'){setUgandaIdentity({fullName:'',idNumber:'',cardNumber:'',dob:''});setSubmittedSheet(true);setBusy(false);return}
      const done = () => { if (mounted.current) { setBusy(false); void refresh() } }
      ;(window as SmileWindow).SmileIdentity!({
        token: session.token, product: session.verification.product || 'biometric_kyc', environment: session.environment, callback_url: session.callbackUrl,
        id_selection: session.verification.idSelection, partner_params: session.partnerParams,
        // V12 collects explicit provider consent; default capture uses smile detection.
        use_strict_mode: false, allow_agent_mode: false, allow_legacy_selfie_fallback: false,
        translation: { language: 'en-GB', locales: { 'en-GB': { selfie: { ess: { alert: { smile: 'Smile with your mouth slightly open', holdStill: 'Hold still and look at the camera', capturing: 'Keep smiling' } }, smart: { alert: { smileRequired: 'Smile with your mouth slightly open', openMouthSmile: 'Keep smiling and open your mouth slightly' } } } } } },
        partner_details: { partner_id: session.partnerId, name: surface==='developer' ? 'Hash PayLink' : 'Pocket by Hash PayLink', logo_url: surface==='developer' ? 'https://developer.hashpaylink.com/hash-logo-transparent.png' : 'https://app.hashpaylink.com/pocket-mark.svg', policy_url: 'https://app.hashpaylink.com/docs/privacy', theme_color: '#171717' },
        onSuccess: (submission?: {jobId:string;userId:string}) => {
          if (!mounted.current) return
          setBusy(false)
          setSubmittedSheet(true)
          setState(current => current && { ...current, canResume: false, canChangeMethod: false, uploadReported: true })
          // An upload notification is only a processing hint, never identity approval.
          void api('uploaded', session.jobId, undefined, submission).then(next => { if (mounted.current) { setState(next); void refresh() } }).catch(() => {
            if (mounted.current) setError('Your upload finished. We will keep checking for your result.')
          })
        }, onClose: done,
        onError: (failure?: { frameOpen?: boolean; errorCode?: string; status?: number }) => {
          if (!mounted.current) return
          if (failure?.frameOpen) return // The provider retains its error and retry screen.
          setBusy(false)
          setError(failure?.errorCode === 'CONSENT_DENIED' ? 'Verification was cancelled.' : 'Verification could not open. Please try again.')
        },
      })
    } catch (reason) { if (mounted.current) { setError(reason instanceof Error ? reason.message : 'Verification could not open.'); setBusy(false); setAutoRetry((reason as {retryable?:boolean})?.retryable !== false); if(country==='UG')void refresh() } } finally { opening.current=false }
  }
  useEffect(()=>{if(state?.jobId && (state.verification?.country==='NG'||state.verification?.country==='UG')){setCountry(state.verification.country);savePocketCountry(email,state.verification.country)}},[state?.jobId,state?.verification?.country,email])
  const basicPassed=Boolean(state?.workflow?.basicPassed ?? state?.workflow?.bvnPassed)
  const bvnAdvanced=state?.workflow?.methods.includes('bvn') ?? true
  const selectedAdditionalMethod=state?.workflow?.methods.includes(additionalMethod)?additionalMethod:bvnAdvanced?'bvn':'nin'
  const basicMethod=state?.workflow?.basicMethod||(state?.jobId?'bvn':'nin')
  const needsAdditional = Boolean(state?.workflow?.needsAdditional) && selectedLevel==='advanced'
  useEffect(() => { setConsent(false) }, [needsAdditional,selectedLevel])
  useEffect(() => { if(state&&!basicPassed)setSelectedLevel('basic');else if(basicPassed&&initialLevel==='advanced')setSelectedLevel('advanced') }, [Boolean(state),basicPassed,initialLevel])
  const complete = state?.workflow ? state.workflow.complete : state?.status === 'passed'
  useEffect(() => { if (complete) setPhoneOpen(false) }, [complete])
  const failed = state?.status === 'failed'
  const guidance = state ? kycGuidance(state) : null
  const passed = state?.status === 'passed'
  const dailyAllowance=country==='UG'?(state?.advancedDailyLimitUsd||PERSONAL_BANK_DAILY_USD.advanced):(state?.basicDailyLimitUsd||PERSONAL_BANK_DAILY_USD.basic)
  const resultTitle = basicPassed && passed && state?.environment==='production' && !state?.workflow?.complete ? country==='UG'?'Verification complete':'Basic verification complete' : guidance?.title ? guidance.title : passed ? state.verified ? 'Verification complete' : 'Sandbox test completed' : 'Verification submitted'
  const resultText = surface==='checkout' && basicPassed && passed && state?.environment==='production' ? 'Your identity check is complete. Return to payment to check your current allowance.' : basicPassed && passed && state?.environment==='production' && !complete ? <>Your daily allowance is {limitDisplay.fromUsd(dailyAllowance)}. {country==='NG'?surface==='developer'?'You can continue with Advanced verification below.':'Advanced verification is optional.':''}</> : guidance?.message ? guidance.message : passed ? state.verified ? surface==='checkout'?'Your identity check passed. Return to payment to continue.':surface==='developer'?'Your identity check passed. You can continue setting up your payments.':'Your identity check passed. You can continue to Pocket.' : 'Your sandbox identity check passed. This is a test result, not a production identity verification.' : 'Your submission has been received. We are checking the result with Smile ID. You can stay here for the update or continue while it processes.'
  const retryable = !complete && guidance?.action !== 'support' && (selectedLevel==='advanced' ? basicPassed && (needsAdditional || state?.canResume === true || state?.status==='failed') : !basicPassed && (state?.canCorrectNames === true || state?.status === 'not_started' || state?.status === 'failed' || state?.canResume === true))
  return <section className="mt-6 space-y-5">
    {!state && !error && <div role="status" aria-label="Loading verification" className="h-44 animate-pulse rounded-3xl bg-gray-200/70 dark:bg-white/10" />}
    {state && <>
      {state.environment === 'sandbox' && <p className="rounded-xl bg-gray-50 px-4 py-3 text-xs leading-5 text-gray-600 dark:bg-[#121212] dark:text-gray-300">{country==='UG'?'Sandbox test. Use Smile ID test details. This does not verify your real identity.':'Sandbox test. Real BVN/NIN records are not checked here. Use Smile ID test details and a matching test photo. This does not verify your real identity.'}</p>}
      {!state.jobId && <div><p className="mb-2 text-xs text-gray-500">Identity document country</p>{cashCheckout?<PocketCountrySelect value={checkoutCountrySelected?country:''} ariaLabel="Identity document country" options={[
        {value:'NG',label:'Nigeria'},
        {value:'UG',label:'Uganda',comingSoon:true},
        {value:'KE',label:'Kenya',comingSoon:true},
      ]} disabled={busy} onChange={value=>{if(value==='NG'){setCountry('NG');setCheckoutCountrySelected(true);setConsent(false);setError('')}}}/>:<PocketSelect value={country} options={[{value:'NG',label:'Nigeria'},{value:'UG',label:'Uganda'}]} onChange={value=>{setCountry(value as 'NG'|'UG');savePocketCountry(email,value as 'NG'|'UG');setUgandaIdentity({fullName:'',idNumber:'',cardNumber:'',dob:''});setConsent(false);setError('');setSelectedLevel('basic')}} disabled={busy} ariaLabel="Identity document country" />}</div>}
      <div aria-label="Verification levels" className="space-y-3">
        <button type="button" onClick={()=>setSelectedLevel('basic')} className={`w-full rounded-2xl border p-4 text-left ${selectedLevel==='basic'?'border-gray-900 dark:border-white':'border-gray-200 dark:border-[#262626]'}`}>
          <span className="flex items-center justify-between text-sm font-semibold"><span>{country==='UG'?'Identity verification':'Basic'}</span>{basicPassed&&<Check aria-label="Basic complete" className="h-4 w-4 text-green-600"/>}</span>
          <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{!basicPassed && <>{country==='UG'?'National ID details':basicMethod==='nin'?'NIN number + selfie':'BVN + selfie'}{surface==='pocket'?' ? ':''}</>}{surface==='pocket'?<>{limitDisplay.fromUsd(dailyAllowance)} daily{limitDisplay.secondary(dailyAllowance) && <small className="mt-1 block">{limitDisplay.secondary(dailyAllowance)}</small>}</>:basicPassed?'Verification complete':null}</span>
        </button>
        {country==='NG' && surface!=='checkout' && <button type="button" disabled={!basicPassed} onClick={()=>setSelectedLevel('advanced')} className={`w-full rounded-2xl border p-4 text-left disabled:opacity-50 ${selectedLevel==='advanced'?'border-gray-900 dark:border-white':'border-gray-200 dark:border-[#262626]'}`}>
          <span className="flex items-center justify-between text-sm font-semibold"><span>Advanced</span>{complete&&<Check aria-label="Advanced complete" className="h-4 w-4 text-green-600"/>}</span>
          <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">{!basicPassed?'Complete Basic first':surface==='developer'?complete?'Verification complete':bvnAdvanced?'BVN or government ID + selfie':'NIN or government ID + selfie':<>{!complete && <>{bvnAdvanced?'BVN or government ID + selfie':'NIN or government ID + selfie'} ? </>}{limitDisplay.fromUsd(state.advancedDailyLimitUsd||PERSONAL_BANK_DAILY_USD.advanced)} daily</>}</span>
        </button>}
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">{surface==='developer'?'Available payment routes and limits are checked separately for your account.':'Verify once for bank transfers, XPay and the developer portal.'}</p>
      {guidance?<div role="status" className="space-y-1"><p className="text-sm font-medium">{guidance.title}</p><p className="text-sm leading-6 text-gray-500 dark:text-gray-400">{guidance.message}</p></div>:passed?<p role="status" className="text-sm text-green-700 dark:text-green-400">{state.environment==='sandbox'?'Sandbox test completed':country==='UG'?'Verification complete':complete?'Advanced verification complete':'Basic verification complete'}</p>:null}
      {needsAdditional && <fieldset disabled={busy} className="space-y-2">
        <legend className="mb-2 text-sm font-medium">Choose how to verify</legend>
        {([{ value: 'bvn', title: 'BVN', description: 'Verify your Bank Verification Number and take a selfie.' }, { value: 'nin', title: 'NIN', description: 'Verify your National Identification Number and take a selfie.' }, { value: 'government_id', title: 'Government ID', description: 'Use an available government-issued ID and take a selfie.' }] as const).filter(option=>state.workflow?.methods.includes(option.value)).map(option => <label key={option.value} className="flex cursor-pointer items-start gap-3 rounded-xl border border-gray-200 p-4 dark:border-white/10">
          <input type="radio" name="identity-method" value={option.value} checked={selectedAdditionalMethod === option.value} onChange={() => { setAdditionalMethod(option.value); setConsent(false) }} className="mt-1 h-4 w-4" />
          <span><span className="block text-sm font-medium">{option.title}</span><span className="mt-1 block text-xs leading-5 text-gray-500 dark:text-gray-400">{option.description}</span></span>
        </label>)}
      </fieldset>}
      {surface==='developer' && retryable && !busy && !providerVisible && new URLSearchParams(window.location.search).get('continueOnPhone')!=='1' && <VerificationPhoneHandoff sessionToken={phoneSessionToken} level={selectedLevel} country={country} method={selectedLevel==='advanced'?selectedAdditionalMethod:basicMethod==='bvn'?'bvn':'nin'} open={phoneOpen} onOpenChange={setPhoneOpen} />}
      {retryable && !phoneOpen && (!cashCheckout||state.jobId||checkoutCountrySelected) && <>
        {country==='UG' && <div className="space-y-4">
          <p className="text-xs text-gray-500">Checks your National ID details. No selfie is required.</p>
          {([{key:'fullName',label:'Full name for payment records',type:'text',max:160},{key:'idNumber',label:'National ID number',type:'text',max:14},{key:'cardNumber',label:'Card number',type:'text',max:40},{key:'dob',label:'Date of birth',type:'date',max:10}] as const).map(field=><label key={field.key} className="block text-sm">{field.label}<input type={field.type} maxLength={field.max} autoComplete="off" disabled={busy} value={ugandaIdentity[field.key]} onChange={e=>setUgandaIdentity(value=>({...value,[field.key]:e.target.value}))} className="mt-2 block w-full rounded-xl border border-gray-200 bg-transparent px-4 py-3 dark:border-white/15" /></label>)}
        </div>}
        {country==='NG' && <p className="text-xs leading-5 text-gray-500 dark:text-gray-400">Enter your first, middle and last names as shown on your ID.</p>}
        <label className="flex items-start gap-3 text-sm leading-6 text-gray-600 dark:text-gray-300"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} className="mt-1 h-4 w-4 shrink-0" />{country==='UG'?'I agree to share my National ID details with Smile ID for verification.':'I agree to share my identity details and selfie with Smile ID for verification.'}</label>
        <button type="button" disabled={!consent || busy || retryAt > 0} onClick={() => void start()} className={`${actionClass} w-full px-4 py-3.5`}>{busy ? country==='UG'?'Submitting verification...':'Opening verification...' : state.canCorrectNames ? 'Correct names' : state.canResume ? 'Continue verification' : needsAdditional ? selectedAdditionalMethod === 'bvn' ? 'Verify BVN' : selectedAdditionalMethod === 'nin' ? 'Verify NIN' : 'Verify government ID' : failed ? 'Try verification again' : state.environment === 'sandbox' ? 'Start sandbox verification' : country==='UG'?'Verify identity':'Verify Basic'}</button>
      </>}
      {selectedLevel==='advanced' && state.canChangeMethod && !providerVisible && !phoneOpen && <button type="button" disabled={busy || retryAt > 0} onClick={()=>void changeMethod()} className="block w-full py-3 text-center text-sm font-semibold disabled:opacity-50">Change verification method</button>}
      {(guidance?.action === 'support') && <a href={supportHref} className="block w-full py-3 text-center text-sm font-semibold">Contact support</a>}
    </>}
    {submittedSheet && <PocketBottomSheet title={resultTitle} dismissOnBackdrop={false} onClose={() => setSubmittedSheet(false)}>
      <div className="pb-2 pt-3 text-center">
        {passed ? <Check aria-hidden="true" className="mx-auto h-14 w-14 text-green-600" /> : failed || state?.status === 'review' ? <Info aria-hidden="true" className="mx-auto h-14 w-14 text-red-500" /> : <Clock3 aria-hidden="true" className="mx-auto h-14 w-14 text-gray-500 dark:text-gray-400" />}
        <h2 className="mt-6 text-2xl font-semibold">{resultTitle}</h2>
        <p className="mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400">{resultText}</p>
        {guidance?.action === 'support' && <a href={supportHref} className="mt-5 block text-sm font-semibold">Contact support</a>}
        <button type="button" onClick={() => setSubmittedSheet(false)} className={`${actionClass} mt-7 w-full px-4 py-3.5`}>Done</button>
      </div>
    </PocketBottomSheet>}
    {error && <div role="alert" className="text-sm text-red-600 dark:text-red-400"><p>{error}</p>{autoRetry && !retryAt && <button type="button" onClick={() => void refresh()} className="mt-3 block min-h-10 font-semibold underline">Try again</button>}</div>}
  </section>
}
