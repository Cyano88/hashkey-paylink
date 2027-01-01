import { Capacitor } from '@capacitor/core'

export const POCKET_MOVE_VIEWS = ['usdc', 'bank', 'pos'] as const
export type PocketMoveView = typeof POCKET_MOVE_VIEWS[number]

export const POCKET_BILL_VIEWS = ['airtime', 'data', 'tv', 'electricity'] as const
export type PocketBillView = typeof POCKET_BILL_VIEWS[number]

export const POCKET_ACTIVITY_VIEWS = ['all', 'purchases', 'bank', 'pos', 'collections'] as const
export type PocketActivityView = typeof POCKET_ACTIVITY_VIEWS[number]

export const POCKET_HOSTNAME = 'pocket.hashpaylink.com'
export const POCKET_ORIGIN = `https://${POCKET_HOSTNAME}`
export const HASH_PAYLINK_APP_ORIGIN = 'https://app.hashpaylink.com'

// The scoped prediction test mode applies only to the Pocket browser site.
// The installed Capacitor app and merchant checkout keep their existing routes.
export function pocketPredictionTestMode() {
  return !isPocketNativeRuntime()
    && typeof window !== 'undefined'
    && window.location.hostname.toLowerCase() === POCKET_HOSTNAME
    && import.meta.env.PROD
    && import.meta.env.VITE_POCKET_PREDICTION_TEST_MODE !== 'false'
}

export function isPocketNativeRuntime() {
  return Capacitor.isNativePlatform()
}

export function isPocketHostname(hostname = typeof window === 'undefined' ? '' : window.location.hostname) {
  return isPocketNativeRuntime() || hostname.toLowerCase() === POCKET_HOSTNAME
}

export function pocketBasePathForHostname(hostname: string) {
  return isPocketHostname(hostname) ? '' : '/pocket'
}

export function hashPayLinkAppOriginForOrigin(origin: string) {
  if (isPocketNativeRuntime()) return HASH_PAYLINK_APP_ORIGIN
  const url = new URL(origin)
  return isPocketHostname(url.hostname) ? HASH_PAYLINK_APP_ORIGIN : url.origin
}

export function pocketRuntimeOrigin() {
  return isPocketNativeRuntime() ? POCKET_ORIGIN : window.location.origin
}

export function pocketApiUrl(path: string) {
  const normalized = path.startsWith('/') ? path : `/${path}`
  return isPocketNativeRuntime() ? `${POCKET_ORIGIN}${normalized}` : normalized
}

// Pocket owns root-level routes on its production hostname. The legacy
// /pocket prefix remains available on localhost so the full monolith can still
// be tested without custom DNS.
export const POCKET_BASE_PATH = pocketBasePathForHostname(typeof window === 'undefined' ? '' : window.location.hostname)

export type PocketRouteState =
  | { section: 'services'; view: 'overview' | 'predictionFunds' | 'predictions' | 'esim' }
  | { section: 'xstocks'; view: 'home' | 'detail' | 'market' | 'activity' | 'portfolio' | 'account' | 'send' | 'receive' | 'trade' | 'swap' | 'request' | 'xpay' | 'notifications' | 'verify-name' }
  | { section: 'home'; view: 'xpay' | 'overview' | 'deposit' | 'send' | 'swap' | 'scan' | 'transfer' | 'receive' | 'pos-manage' }
  | { section: 'profile'; view: 'details' | 'verify-name' }
  | { section: 'notifications'; view: 'inbox' }
  | { section: 'move'; view: PocketMoveView }
  | { section: 'bills'; view: PocketBillView | 'overview' }
  | { section: 'cards'; view: 'overview' }
  | { section: 'activity'; view: PocketActivityView }
  | { section: 'assistant'; view: 'circle-pocket' }

export const POCKET_ROUTES = {
  services: '/services',
  predictions: '/services/predictions',
  predictionFunds: '/services/predictions/portfolio',
  esim: '/services/esim',
  root: '/',
  home: '/home',
  transfer: '/home/transfer',
  receive: '/home/receive',
  deposit: '/home/deposit',
  send: '/home/send',
  scan: '/home/scan',
  swap: '/home/swap',
  profile: '/profile',
  verifyName: '/profile/verify-name',
  notifications: '/notifications',
  usdc: '/move/usdc',
  bank: '/move/bank',
  xpay: '/xpay',
  pos: '/move/pos',
  posManage: '/move/pos/manage',
  bills: '/bills',
  cards: '/cards',
  airtime: '/bills/airtime',
  data: '/bills/data',
  tv: '/bills/tv',
  electricity: '/bills/electricity',
  activity: '/activity',
  bankActivity: '/activity/bank',
  posActivity: '/activity/pos',
  billsActivity: '/activity/bills',
  purchasesActivity: '/activity/purchases',
  collectionsActivity: '/activity/collections',
  assistant: '/assistant',
} as const

function cleanPathname(pathname: string) {
  const rawPath = pathname.split(/[?#]/, 1)[0] || '/'
  const withLeadingSlash = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  return withLeadingSlash.length > 1 ? withLeadingSlash.replace(/\/+$/, '') : '/'
}

export function resolvePocketRoute(pathname: string): PocketRouteState | null {
  const path = cleanPathname(pathname)
  if ((path === POCKET_ROUTES.predictionFunds || path === '/services/predictions/funds') && (import.meta.env.VITE_POCKET_WORLD_PREVIEW === 'true' || pocketPredictionTestMode())) return {section:'services',view:'predictionFunds'}
  if (path === POCKET_ROUTES.predictions && (import.meta.env.VITE_POCKET_WORLD_PREVIEW === 'true' || pocketPredictionTestMode())) return {section:'services',view:'predictions'}
  if (path === POCKET_ROUTES.services) return { section: 'services', view: 'overview' }
  if (path === POCKET_ROUTES.esim) return { section: 'services', view: 'esim' }
  if (path === '/xpay' || /^\/xpay\/checkout\/xp_[0-9a-f-]{36}$/.test(path)) return {section:'home',view:'xpay'}
  if (/^\/xpay\/[0-9a-f-]{36}$/.test(path)) return { section: 'xstocks', view: 'xpay' }
  const stockView = path.match(/^\/xstocks\/(home|detail|market|activity|portfolio|account|send|receive|trade|swap|request|xpay|notifications|verify-name)$/)?.[1]
  if (stockView) return { section: 'xstocks', view: stockView as Extract<PocketRouteState, { section: 'xstocks' }>['view'] }
  if (path === POCKET_ROUTES.home) return { section: 'home', view: 'overview' }
  if (path === POCKET_ROUTES.transfer) return { section: 'home', view: 'transfer' }
  if (path === POCKET_ROUTES.receive) return { section: 'home', view: 'receive' }
  if (path === POCKET_ROUTES.deposit) return { section: 'home', view: 'deposit' }
  if (path === POCKET_ROUTES.scan) return { section: 'home', view: 'scan' }
  if (path === POCKET_ROUTES.send) return { section: 'home', view: 'send' }
  if (path === POCKET_ROUTES.swap) return { section: 'home', view: 'swap' }
  if (path === POCKET_ROUTES.profile) return { section: 'profile', view: 'details' }
  if (path === POCKET_ROUTES.verifyName) return { section: 'profile', view: 'verify-name' }
  if (path === POCKET_ROUTES.notifications) return { section: 'notifications', view: 'inbox' }
  if (path === POCKET_ROUTES.usdc) return { section: 'move', view: 'usdc' }
  if (path === POCKET_ROUTES.bank) return { section: 'move', view: 'bank' }
  if (path === POCKET_ROUTES.posManage) return { section: 'home', view: 'xpay' }
  if (path === POCKET_ROUTES.pos) return { section: 'home', view: 'xpay' }
  if (path === POCKET_ROUTES.cards) return { section: 'cards', view: 'overview' }
  if (path === POCKET_ROUTES.bills) return { section: 'bills', view: 'overview' }
  if (path === POCKET_ROUTES.airtime) return { section: 'bills', view: 'airtime' }
  if (path === POCKET_ROUTES.data) return { section: 'bills', view: 'data' }
  if (path === POCKET_ROUTES.tv) return { section: 'bills', view: 'tv' }
  if (path === POCKET_ROUTES.electricity) return { section: 'bills', view: 'electricity' }
  if (path === POCKET_ROUTES.activity) return { section: 'activity', view: 'all' }
  if (path === POCKET_ROUTES.bankActivity) return { section: 'activity', view: 'bank' }
  if (path === POCKET_ROUTES.posActivity) return { section: 'activity', view: 'pos' }
  if (path === POCKET_ROUTES.billsActivity || path === POCKET_ROUTES.purchasesActivity) return { section: 'activity', view: 'purchases' }
  if (path === POCKET_ROUTES.collectionsActivity) return { section: 'activity', view: 'collections' }
  if (path === POCKET_ROUTES.assistant) return { section: 'assistant', view: 'circle-pocket' }
  return null
}

export function pocketPathFor(state: PocketRouteState) {
  if (state.section === 'services') return state.view === 'esim' ? POCKET_ROUTES.esim : POCKET_ROUTES.services
  if (state.section === 'xstocks') return '/xstocks/' + state.view
  if (state.section === 'home') return state.view === 'xpay' ? POCKET_ROUTES.xpay : state.view === 'pos-manage' ? POCKET_ROUTES.posManage : state.view === 'transfer' ? POCKET_ROUTES.transfer : state.view === 'receive' ? POCKET_ROUTES.receive : state.view === 'scan' ? POCKET_ROUTES.scan : state.view === 'deposit' ? POCKET_ROUTES.deposit : state.view === 'send' ? POCKET_ROUTES.send : state.view === 'swap' ? POCKET_ROUTES.swap : POCKET_ROUTES.home
  if (state.section === 'profile') return state.view === 'verify-name' ? POCKET_ROUTES.verifyName : POCKET_ROUTES.profile
  if (state.section === 'notifications') return POCKET_ROUTES.notifications
  if (state.section === 'move') return POCKET_ROUTES[state.view]
  if (state.section === 'bills') return state.view === 'overview' ? POCKET_ROUTES.bills : POCKET_ROUTES[state.view]
  if (state.section === 'cards') return POCKET_ROUTES.cards
  if (state.section === 'assistant') return POCKET_ROUTES.assistant
  if (state.view === 'all') return POCKET_ROUTES.activity
  return state.view === 'bank'
    ? POCKET_ROUTES.bankActivity
    : state.view === 'pos'
      ? POCKET_ROUTES.posActivity
      : state.view === 'purchases'
        ? POCKET_ROUTES.purchasesActivity
        : POCKET_ROUTES.collectionsActivity
}

export function pocketUrl(path: string) {
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${POCKET_ORIGIN}${normalized}`
}

export function pocketLegacyEntryUrl(state: PocketRouteState) {
  const params = new URLSearchParams({ product: 'circle-pocket' })
  if (state.section === 'home') params.set('pocket', 'home')
  if (state.section === 'profile') params.set('pocket', 'profile')
  if (state.section === 'notifications') params.set('pocket', 'notifications')
  if (state.section === 'move') params.set('pocket', `move:${state.view}`)
  if (state.section === 'bills') params.set('pocket', `bills:${state.view}`)
  if (state.section === 'cards') params.set('pocket', 'cards')
  if (state.section === 'activity') params.set('pocket', `activity:${state.view}`)
  if (state.section === 'assistant') params.set('agent', 'hash')
  return `/?${params.toString()}`
}
