import usePocketOperationRecovery from './hooks/usePocketOperationRecovery'
import PocketCardsPage from './pages/PocketCardsPage'
import {activePocketEvmSession} from './controllers/usePocketWalletController'
import {reconcileCircleEvmEmailWithdraw} from '../lib/circleEvmEmailWallet'
import usePocketSendRecovery from './hooks/usePocketSendRecovery'
import usePocketEmbeddedWallet from './hooks/usePocketEmbeddedWallet'
﻿import { PocketReceiptReportProvider } from './components/PocketReceiptReport'
import PocketTransferMenuPage from './pages/PocketTransferMenuPage'
import './pocketTheme.css'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { isPocketNativeRuntime, pocketPredictionTestMode, POCKET_BASE_PATH, POCKET_ROUTES, resolvePocketRoute } from './lib/pocketRoutes'
import PocketLoadingState from './components/PocketLoadingState'
import PocketSessionSplash from './components/PocketSessionSplash'
import type { PocketNavTab } from './components/PocketBottomNav'
import usePocketIdentity from './hooks/usePocketIdentity'
import usePocketSessionSplash from './hooks/usePocketSessionSplash'
import usePocketProfile from './hooks/usePocketProfile'
import usePocketPushNotifications from './hooks/usePocketPushNotifications'
import { prefetchPocketWalletSnapshot } from './hooks/usePocketWallets'
import { prefetchPocketActivity } from './hooks/usePocketActivity'
import { readPocketBankWithdrawStatus, registerPocketBankWithdrawTransfer, confirmPocketBankWithdraw } from './api/pocketBankWithdrawClient'
import { readPendingBankPayouts, saveActivePocketBankPayout, detachActivePocketBankPayout, clearActivePocketBankPayout, readActivePocketBankPayout, readActivePocketBankPayoutAcceptance, readActivePocketBankPayoutTransfer } from './lib/pocketBankPayoutState'
import { registerPocketRefreshHandler } from './lib/pocketRefresh'
import { preparePocketWalletsAfterSignIn, unlockPocketBaseWallet, reconnectPocketBaseWallet, restorePocketWalletSession } from './controllers/usePocketWalletController'
import { circleLoginScope, mayRestoreCircleLogin, rememberCircleLogin } from './lib/pocketCircleEntry'
import { Lock } from './components/PocketIcons'
import PocketPaymentSecurityGate from './components/PocketPaymentSecurityGate'
import PocketProgressDots from './components/PocketProgressDots'
import PocketPredictionTestNotice from './components/PocketPredictionTestNotice'

const PocketActivityPage = lazy(() => import('./pages/PocketActivityPage'))

function pocketWalletUnlockError(reason: unknown) {
  const message = reason instanceof Error ? reason.message : ''
  if (/cancel/i.test(message)) return 'Circle wallet sign-in was cancelled.'
  if (/does not match|mismatch/i.test(message)) return 'This Circle wallet does not match your Pocket account.'
  if (/expired|unauthori[sz]ed|invalid.*session|\b401\b/i.test(message)) return 'Your Circle sign-in has expired. Sign in again to continue.'
  if (/network|fetch|could not reach|timed? ?out/i.test(message)) return 'Pocket could not reach Circle securely. Check your connection and try again.'
  if (/still being prepared|not ready yet/i.test(message)) return 'Your Circle wallet is still being prepared. Try again in a moment.'
  return 'Wallet setup did not finish. Try again to continue.'
}

function prepareAdditionalPocketWallets(email: string, getAccessToken: () => Promise<string | null>, session: Awaited<ReturnType<typeof unlockPocketBaseWallet>>, privyUserId: string, shouldContinue: () => boolean) {
  void preparePocketWalletsAfterSignIn({ email, getAccessToken, session: session.session, privyUserId, shouldContinue })
    .catch(reason => console.warn('[Pocket wallet setup] secondary networks deferred', reason instanceof Error ? reason.name : 'unknown'))
}

const PocketAssistantPage = lazy(() => import('./pages/PocketAssistantPage'))
const PocketBillsPage = lazy(() => import('./pages/PocketBillsPage'))
const PocketPredictionsPage = lazy(() => import('./pages/PocketPredictionsPage'))
const PocketServicesPage = lazy(() => import('./pages/PocketServicesPage'))
const PocketEsimPage = lazy(() => import('./pages/PocketEsimPage'))
const PocketLandingPage = lazy(() => import('./pages/PocketLandingPage'))
const loadPocketHome = () => import('./pages/PocketHomePage')
const PocketHomePage = lazy(loadPocketHome)
const PocketBaseStocksPage = lazy(() => import('./pages/PocketBaseStocksPage'))
const PocketXStocksPage = lazy(() => import('./pages/PocketXStocksPage'))
const PocketProfilePage = lazy(() => import('./pages/PocketProfilePage'))
const PocketVerifyNamePage = lazy(() => import('./pages/PocketVerifyNamePage'))
const PocketDepositPage = lazy(() => import('./pages/PocketDepositPage'))
const PocketSwapPage = lazy(() => import('./pages/PocketSwapPage'))
const PocketScanPage = lazy(() => import('./pages/PocketScanPage'))
const PocketSendPage = lazy(() => import('./pages/PocketSendPage'))
const PocketNotificationsPage = lazy(() => import('./pages/PocketNotificationsPage'))
const PocketMoveBankPage = lazy(() => import('./pages/PocketMoveBankPage'))
const PocketUnifiedXPayPage = lazy(() => import('./pages/PocketUnifiedXPayPage'))
const PocketMoveUsdcPage = lazy(() => import('./pages/PocketMoveUsdcPage'))

function PocketPageBoundary({ active, children }: { active: PocketNavTab; children: ReactNode }) {
  return <Suspense fallback={<PocketLoadingState active={active} />}>{children}</Suspense>
}

function PocketWalletUnlockScreen({ error, onRetry }: { error: string; onRetry: () => void }) {
  return <main data-pocket-auth="true" data-pocket-auth-surface className='fixed inset-0 z-[60] flex items-center justify-center bg-[#F5F5F7] px-6 overflow-y-auto pb-[max(1.5rem,var(--pocket-safe-bottom))] pt-[max(1.5rem,var(--pocket-safe-top))] text-gray-950 dark:bg-black dark:text-white'>
    <section className='w-full max-w-[390px] rounded-[28px] border border-gray-200 bg-white p-6 text-center shadow-xl dark:border-[#262626] dark:bg-[#121212]'>
      <span className='mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-blue-50 text-xl dark:bg-blue-400/10'>â—Ž</span>
      <h1 className='mt-4 text-xl font-black tracking-tight'>{error ? 'Unlock your Pocket wallets' : 'Opening your Pocket wallets'}</h1>
      <p className='mt-2 text-sm leading-6 text-gray-500 dark:text-gray-400'>{error || 'Complete the Circle wallet check once, then Pocket can prepare requests, deposits, and payments without interrupting you later.'}</p>
      {error ? <button type='button' onClick={onRetry} className='pocket-cta-primary mt-5 w-full px-5'>Try wallet unlock again</button> : <span className='mx-auto mt-5 block h-3 w-3 animate-pulse rounded-full bg-blue-600' aria-label='Unlocking Circle wallet' />}
    </section>
  </main>
}

function PocketWalletAccessScreen({ error, busy, onRetry }: { error: string; busy: boolean; onRetry: () => void }) {
  return <main data-pocket-auth="true" data-pocket-auth-surface className='fixed inset-0 z-[60] flex items-center justify-center bg-[#F5F5F7] px-6 pb-[max(1.5rem,var(--pocket-safe-bottom))] pt-[max(1.5rem,var(--pocket-safe-top))] text-gray-950'>
    <section className='w-full max-w-[390px] text-center'>
      <span className='mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-gray-200 bg-white text-blue-600 shadow-sm'><Lock className='h-6 w-6' /></span>
      <p className='mt-6 text-[10px] font-black uppercase tracking-[0.22em] text-gray-400'>One final step</p>
      <h1 className='mx-auto mt-3 max-w-[320px] text-2xl font-black leading-tight tracking-[-0.035em]'>Sign in to your Circle Pocket wallet</h1>
      <p className='mx-auto mt-3 max-w-[310px] text-sm font-medium leading-6 text-gray-500'>Continue to your account and securely open all your Pocket wallets.</p>
      {busy ? (
        <PocketProgressDots label='Opening Circle wallet sign in' />
      ) : (
        <>
          {error && <p className='mx-auto mt-5 max-w-[310px] text-xs font-semibold leading-5 text-gray-500' role='status'>{error}</p>}
          <button type='button' onClick={onRetry} className='mt-4 min-h-11 px-5 text-sm font-bold text-blue-600'>{error ? 'Retry wallet setup' : 'Continue with Circle'}</button>
        </>
      )}
    </section>
  </main>
}

function pocketRelativePath(pathname: string) {
  if (!POCKET_BASE_PATH || !pathname.startsWith(POCKET_BASE_PATH)) return pathname
  return pathname.slice(POCKET_BASE_PATH.length) || '/'
}

export default function CirclePocketApp() {
  const identity = usePocketIdentity()
  const account = identity.ready && identity.authenticated && identity.user?.id && identity.email
    ? JSON.stringify([identity.user.id, identity.email])
    : ''
  return <PocketAccountApp key={account} account={account} />
}

function PocketAccountApp({ account }: { account: string }) {
  usePocketEmbeddedWallet()

  const location = useLocation()
  const navigate = useNavigate()
  const relativePath = pocketRelativePath(location.pathname)
  const landing = relativePath === '/'
  const route = useMemo(() => landing ? null : resolvePocketRoute(relativePath), [landing, relativePath])
  const stocks = route?.section === 'xstocks'
  const predictionTestMode = pocketPredictionTestMode()
  const [previewAccepted,setPreviewAccepted]=useState(()=>{
    if(!account)return false
    try{
      const userId=JSON.parse(account)[0]
      return typeof userId==='string'&&window.localStorage.getItem(`pocket:prediction-preview-consent:v1:${userId}`)==='accepted'
    }catch{return false}
  })
  const { ready, authenticated, email, user, getAccessToken } = usePocketIdentity()
  const unlockedEmail = useRef('')
  const automaticWalletSignInEmail = useRef('')
  const [walletUnlockState, setWalletUnlockState] = useState<'checking' | 'reconnect' | 'ready'>('checking')
  const [walletUnlockError, setWalletUnlockError] = useState('')
  const [walletUnlockBusy, setWalletUnlockBusy] = useState(false)
  const [initialDataReady, setInitialDataReady] = useState(false)
  const [paymentSecurityReady, setPaymentSecurityReady] = useState(false)
  const authorized = Boolean(account) && walletUnlockState === 'ready' && unlockedEmail.current === email
  const activeIdentity = useRef(email)
  useLayoutEffect(() => { activeIdentity.current = email; return () => { activeIdentity.current = '' } }, [email])
  const verifiedScope = useRef('')
  usePocketSendRecovery({ authenticated: authorized, email, getAccessToken })
  usePocketOperationRecovery({ authenticated: authorized, email, getAccessToken })
  usePocketPushNotifications({ ready, authenticated: authorized, getAccessToken, navigate })
  const profile = usePocketProfile({ authenticated: authorized, email, getAccessToken })
  useEffect(() => { if (ready && authenticated && !stocks) void loadPocketHome().catch(() => undefined) }, [ready, authenticated, stocks])
  const sessionResolved = ready && (!authenticated || (
    walletUnlockState === 'reconnect' || (authorized && profile.loaded && !profile.busy && (stocks || initialDataReady))
  ))
  const [launchSurface] = useState(() => landing || isPocketNativeRuntime())
  // Keep the launcher above every authenticated startup gate. It should fade
  // directly onto Home (or a real recovery screen), never onto a blank loader.
  const launchDestinationReady = sessionResolved && (!authenticated || (
    !landing
    && (walletUnlockState === 'reconnect' || (!landing && authorized && paymentSecurityReady))
  ))
  const splashState = usePocketSessionSplash(launchSurface, launchDestinationReady)

  useEffect(() => {
    if (!ready || !authenticated || !email) {
      unlockedEmail.current = ''
      verifiedScope.current = ''
      automaticWalletSignInEmail.current = ''
      setWalletUnlockError('')
      setWalletUnlockState('checking')
      return
    }
    if (!account || (predictionTestMode && !previewAccepted)) return
    if (unlockedEmail.current === email) {
      setWalletUnlockState('ready')
      return
    }
    let active = true
    setWalletUnlockState('checking')
    setWalletUnlockError('')
    void (async () => {
      const scope = circleLoginScope(await getAccessToken(), user?.id || '', email)
      if (!active) return null
      verifiedScope.current = scope
      if (!scope && !isPocketNativeRuntime()) throw new Error('Pocket could not verify your sign-in. Check your connection and try again.')
      return mayRestoreCircleLogin(scope) ? restorePocketWalletSession(email, { userId: user?.id || '', getAccessToken, shouldContinue: () => active }) : null
    })().then(async session => {
        if (!active) return
        if (!session) {
          setWalletUnlockError('Verify your Circle wallet to open Pocket.')
          setWalletUnlockState('reconnect')
          return
        }
        automaticWalletSignInEmail.current = email
        // Authentication should depend on the primary Base wallet only. Additional
        // network provisioning is lazy so one secondary Circle wallet cannot lock
        // the user out after a successful OTP.
        const unlocked = await unlockPocketBaseWallet({ authenticated, email, getAccessToken, privyUserId: user?.id || '', shouldContinue: () => active })
        if (!active) return
        unlockedEmail.current = email
        setWalletUnlockState('ready')
        prepareAdditionalPocketWallets(email, getAccessToken, unlocked, user?.id || '', () => active)
      })
      .catch(reason => {
        if (!active) return
        if (!isPocketNativeRuntime()) automaticWalletSignInEmail.current = email
        setWalletUnlockError(pocketWalletUnlockError(reason))
        setWalletUnlockState('reconnect')
      })
    return () => { active = false }
  }, [account, authenticated, email, ready, user?.id, getAccessToken, predictionTestMode, previewAccepted])

  useEffect(() => {
    setPaymentSecurityReady(false)
  }, [authenticated, email])

  const reconnectWallet = useCallback(async () => {
    if (!account || (predictionTestMode && !previewAccepted) || !ready || !authenticated || !email || walletUnlockBusy) return
    setWalletUnlockBusy(true)
    setWalletUnlockError('')
    try {
      const scope = verifiedScope.current || circleLoginScope(await getAccessToken(), user?.id || '', email)
      if (!scope && !isPocketNativeRuntime()) throw new Error('Pocket could not verify your sign-in. Check your connection and try again.')
      verifiedScope.current = scope
      const unlocked = await reconnectPocketBaseWallet({
        // Web retries should first reuse a Circle session that already passed OTP.
        // Native keeps its existing fresh-OTP/biometric recovery behavior.
        requireOtp: isPocketNativeRuntime() || !mayRestoreCircleLogin(scope),
        prepareAdditionalWallets: false,
        onCircleSession: () => rememberCircleLogin(scope),
        authenticated,
        email,
        privyUserId: user?.id || '',
        getAccessToken,
        shouldContinue: () => activeIdentity.current === email,
      })
      if (activeIdentity.current !== email) return
      rememberCircleLogin(scope)
      unlockedEmail.current = email
      setWalletUnlockState('ready')
      prepareAdditionalPocketWallets(email, getAccessToken, unlocked, user?.id || '', () => activeIdentity.current === email)
    } catch (reason) {
      if (activeIdentity.current !== email) return
      setWalletUnlockError(pocketWalletUnlockError(reason))
      setWalletUnlockState('reconnect')
    } finally {
      setWalletUnlockBusy(false)
    }
  }, [authenticated, email, getAccessToken, ready, walletUnlockBusy, account, predictionTestMode, previewAccepted])

  useEffect(() => {
    if (!account || (predictionTestMode && !previewAccepted) || walletUnlockState !== 'reconnect' || walletUnlockBusy || !email || automaticWalletSignInEmail.current === email) return
    const timer = window.setTimeout(() => { automaticWalletSignInEmail.current = email; void reconnectWallet() }, 0)
    return () => window.clearTimeout(timer)
  }, [email, reconnectWallet, walletUnlockBusy, walletUnlockState, account, predictionTestMode, previewAccepted])


  useEffect(() => {
    if (!landing || !sessionResolved || !authenticated) return
    navigate(`${POCKET_BASE_PATH}${POCKET_ROUTES.home}`, { replace: true })
  }, [authenticated, landing, navigate, sessionResolved])

  useEffect(() => {
    if (!ready || authenticated || landing) return
    navigate(`${POCKET_BASE_PATH}${POCKET_ROUTES.root}`, { replace: true })
  }, [authenticated, landing, navigate, ready])

  useEffect(() => {
    if (!authorized || !email) return
    return registerPocketRefreshHandler(profile.reload)
  }, [authorized, email, profile.reload])

  useEffect(() => {
    if (stocks || !ready || !authorized || !email) return
    let active = true
    setInitialDataReady(false)
    const controller = new AbortController()
    const walletSnapshot = prefetchPocketWalletSnapshot({ email, getAccessToken, signal: controller.signal })
    const recentActivity = prefetchPocketActivity({ email, getAccessToken, recent: true, signal: controller.signal })
    const activityDeadline = new Promise<void>(resolve => window.setTimeout(resolve, 900))
    void Promise.allSettled([
      walletSnapshot,
      Promise.race([recentActivity, activityDeadline]),
    ]).then(() => { if (active) setInitialDataReady(true) })
    return () => { active = false; controller.abort() }
  }, [authorized, email, getAccessToken, ready, stocks])

  useEffect(() => {
    if (!ready || !authorized) return
    let checking = false
    const reconcile = async () => {
      if(checking||document.visibilityState!=='visible')return
      checking=true
      const owner=email
      try{
        const accessToken=await getAccessToken();if(!accessToken||activeIdentity.current!==owner)return
        for(const record of readPendingBankPayouts(owner)){
          if(activeIdentity.current!==owner)return
          const intentId=record.intentId
          try{
            let payout=await readPocketBankWithdrawStatus({accessToken,intentId})
            if(activeIdentity.current!==owner)return
            if(['refunded','failed','sent'].includes(payout.state)||payout.handoffVerified){clearActivePocketBankPayout(intentId);continue}
            if(record.txHash&&record.walletAddress){
              payout=await registerPocketBankWithdrawTransfer({accessToken,request:{intent_id:intentId,tx_hash:record.txHash}})
              if(activeIdentity.current!==owner)return
              await confirmPocketBankWithdraw({accessToken,request:{intent_id:intentId,order_id:payout.orderId,tx_hash:record.txHash,wallet_address:record.walletAddress}})
            }
            if(!record.txHash&&record.challengeId){
              const session=activePocketEvmSession(owner,'base',record.walletAddress)
              if(session){const result=await reconcileCircleEvmEmailWithdraw({session,challengeId:record.challengeId,transactionId:record.transactionId,timeoutMs:2500});if(activeIdentity.current!==owner)return;if(result.state==='confirmed'&&result.txHash){
                saveActivePocketBankPayout(intentId,result.txHash,owner,session.wallet.address);detachActivePocketBankPayout(intentId)
                payout=await registerPocketBankWithdrawTransfer({accessToken,request:{intent_id:intentId,tx_hash:result.txHash}})
                await confirmPocketBankWithdraw({accessToken,request:{intent_id:intentId,order_id:payout.orderId,tx_hash:result.txHash,wallet_address:session.wallet.address}})
              }}
            }
          }catch{/* Keep unresolved provider state and retry quietly. */}
        }
      }catch{/* Session or provider unavailable; retain pending records. */}finally{checking=false}
    }

    void reconcile()
    const interval = window.setInterval(reconcile, 15_000)
    const refreshVisible = () => { if (document.visibilityState === 'visible') void reconcile() }
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [authorized, email, getAccessToken, ready])

  useEffect(() => {
    if (landing || route) return
    navigate(`${POCKET_BASE_PATH}${POCKET_ROUTES.home}`, { replace: true })
  }, [landing, navigate, route])

  const testRouteAllowed = route?.section === 'home' && (route.view === 'overview' || route.view === 'deposit' || route.view === 'transfer' || route.view === 'receive' || route.view === 'send' || route.view === 'swap')
    || route?.section === 'xstocks' && ['home','detail','market','activity','portfolio','send','receive','trade','swap','notifications'].includes(route.view)
    || route?.section === 'services' && (route.view === 'overview' || route.view === 'predictions' || route.view === 'predictionFunds')
    || route?.section === 'profile'
    || route?.section === 'cards'
    || route?.section === 'bills'
    || route?.section === 'move' && route.view === 'bank'
    || route?.section === 'activity'
    || route?.section === 'notifications'
  useEffect(() => {
    if (!predictionTestMode || landing || !route || testRouteAllowed) return
    navigate(`${POCKET_BASE_PATH}${POCKET_ROUTES.home}`, { replace: true })
  }, [landing, navigate, predictionTestMode, route, testRouteAllowed])

  const active: PocketNavTab = route?.section === 'home'
      ? 'home'
      : route?.section === 'services' ? 'services'
      : route?.section === 'profile'
      ? 'profile'
      : route?.section === 'bills'
        ? 'bills'
        : route?.section === 'cards' ? 'cards'
        : route?.section === 'activity'
          ? 'activity'
          : 'home'
  let content: ReactNode = null
  const concealLaunchContent = splashState !== 'idle' && (!sessionResolved || (authenticated && landing))
  if (predictionTestMode && ready && authenticated && !previewAccepted) content = <PocketPredictionTestNotice onProceed={()=>{
    try{const userId=JSON.parse(account)[0];if(typeof userId==='string')window.localStorage.setItem(`pocket:prediction-preview-consent:v1:${userId}`,'accepted')}catch{/* Keep consent in this session if storage is unavailable. */}
    setPreviewAccepted(true)
  }} />
  else if (ready && authenticated && (!account || walletUnlockState === 'checking')) content = <main data-pocket-auth-surface className='fixed inset-0 flex items-center justify-center bg-[#F5F5F7] dark:bg-black'><PocketProgressDots label='Checking wallet access' /></main>
  else if (ready && authenticated && !authorized) content = <PocketWalletAccessScreen error={walletUnlockError} busy={walletUnlockBusy || automaticWalletSignInEmail.current !== email} onRetry={() => { void reconnectWallet() }} />
  else if (concealLaunchContent) content = <main className="min-h-screen bg-[#F5F5F7]" aria-hidden="true" />
  else if (!ready) content = <PocketLoadingState active={active} />
  else if (!authenticated) content = <PocketPageBoundary active='home'><PocketLandingPage /></PocketPageBoundary>
  else if (landing) content = <PocketPageBoundary active="home"><PocketLandingPage /></PocketPageBoundary>
  else if (route?.section === 'services') content = <PocketPageBoundary active="services">{route.view === 'predictions' || route.view === 'predictionFunds' ? <PocketPredictionsPage funds={route.view === 'predictionFunds'} /> : route.view === 'esim' ? <PocketEsimPage /> : <PocketServicesPage />}</PocketPageBoundary>
  else if (route?.section === 'xstocks' && (['home','market','portfolio','trade'].includes(route.view) || (route.view === 'detail' && (new URLSearchParams(location.search).get('asset')||'').endsWith('c')))) content = <PocketPageBoundary active="services"><PocketBaseStocksPage view={route.view} /></PocketPageBoundary>
  else if (route?.section === 'xstocks' && route.view === 'account') content = <PocketPageBoundary active="profile"><PocketProfilePage /></PocketPageBoundary>
  else if (route?.section === 'xstocks' && route.view === 'verify-name') content = <PocketPageBoundary active="profile"><PocketVerifyNamePage /></PocketPageBoundary>
  else if (route?.section === 'xstocks' && route.view !== 'account' && route.view !== 'verify-name') content = <PocketPageBoundary active={route.view === 'portfolio' ? 'profile' : route.view === 'xpay' ? 'xpay' : route.view === 'activity' ? 'activity' : 'home'}><PocketXStocksPage view={route.view} /></PocketPageBoundary>
  else if (route?.section === 'home' && (route.view === 'transfer' || route.view === 'receive')) content = <PocketPageBoundary active="home"><PocketTransferMenuPage kind={route.view === 'transfer' ? 'send' : 'receive'} /></PocketPageBoundary>
  else if (route?.section === 'home' && route.view === 'xpay') content = <PocketPageBoundary active="home"><PocketUnifiedXPayPage /></PocketPageBoundary>
  else if (route?.section === 'home' && route.view === 'deposit') content = <PocketPageBoundary active="home"><PocketDepositPage /></PocketPageBoundary>
  else if (route?.section === 'home' && route.view === 'scan') content = <PocketPageBoundary active='home'><PocketScanPage /></PocketPageBoundary>
  else if (route?.section === 'home' && route.view === 'send') content = <PocketPageBoundary active="home"><PocketSendPage /></PocketPageBoundary>
  else if (route?.section === 'home' && route.view === 'swap') content = <PocketPageBoundary active="home"><PocketSwapPage /></PocketPageBoundary>
  else if (route?.section === 'home') content = <PocketPageBoundary active="home"><PocketHomePage /></PocketPageBoundary>
  else if (route?.section === 'profile' && route.view === 'verify-name') content = <PocketPageBoundary active="profile"><PocketVerifyNamePage /></PocketPageBoundary>
  else if (route?.section === 'profile') content = <PocketPageBoundary active="profile"><PocketProfilePage /></PocketPageBoundary>
  else if (route?.section === 'notifications') content = <PocketPageBoundary active="home"><PocketNotificationsPage /></PocketPageBoundary>
  else if (route?.section === 'bills') content = <PocketPageBoundary active="bills"><PocketBillsPage view={route.view} /></PocketPageBoundary>
  else if (route?.section === 'cards') content = <PocketPageBoundary active="cards"><PocketCardsPage /></PocketPageBoundary>
  else if (route?.section === 'activity') content = <PocketPageBoundary active="activity"><PocketActivityPage view={route.view} /></PocketPageBoundary>
  else if (route?.section === 'assistant') content = <PocketPageBoundary active="home"><PocketAssistantPage /></PocketPageBoundary>
  else if (route?.section === 'move' && route.view === 'usdc') content = <PocketPageBoundary active="home"><PocketMoveUsdcPage /></PocketPageBoundary>
  else if (route?.section === 'move' && route.view === 'bank') content = <PocketPageBoundary active="home"><PocketMoveBankPage /></PocketPageBoundary>

  const securedContent = authorized
    ? <PocketPaymentSecurityGate email={email} getAccessToken={getAccessToken} onInitialStateResolved={() => setPaymentSecurityReady(true)}>{content}</PocketPaymentSecurityGate>
    : content
  return (
    <>
      <PocketReceiptReportProvider key={email} getAccessToken={authorized ? getAccessToken : undefined}>{securedContent}</PocketReceiptReportProvider>
      <PocketSessionSplash state={splashState} />
    </>
  )
}

