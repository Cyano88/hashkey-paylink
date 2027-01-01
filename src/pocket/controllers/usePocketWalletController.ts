import { preparePocketWalletNetworks } from '../lib/pocketWalletBootstrap'
import { balanceOwner, readCachedPocketBalance, replacePocketBalanceWallets } from '../lib/pocketBalanceCache'
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePrivy } from '@privy-io/react-auth'
import { Capacitor } from '@capacitor/core'
import {isAddress} from 'viem'
import { PRIVY_AUTH_ENABLED, PRIVY_APP_ID } from '../../lib/authMode'
import { restorePocketBrowserSession, savePocketBrowserSession, updatePocketBrowserSession } from '../lib/pocketBrowserSession'
import {prepareBrowserWalletSession} from '../../lib/prepareBrowserWalletSession'
import {
  canUseCircleEvmEmailWallet,
  connectCircleEvmEmailWallet,
  resumeCircleArcMainnetWallet,
  resumeCircleAdditionalEvmWallet,
  resumeCircleProductionEvmWallet,
  restoreActivatedCircleEvmSession,
  type CircleEvmEmailSession,
} from '../../lib/circleEvmEmailWallet'
import {
  canUseCircleSolanaEmailWallet,
  connectCircleSolanaEmailWallet,
  resumeCircleSolanaEmailWallet,
} from '../../lib/circleSolanaEmailWallet'
import { CHAIN_META } from '../../lib/chains'
import { linkPocketWallet, readPocketWallet, readPocketWallets } from '../api/pocketWalletLinkClient'
import type { PocketNetwork } from '../lib/pocketSchemas'
import { deletePocketSecureWalletSession, PocketWalletSessionRecoveryRequiredError, readPocketSecureWalletSession, savePocketSecureWalletSession, secureSessionForNetwork } from '../lib/pocketSecureWalletSession'
import { pocketQuickApprovalCredentialSaved, readPocketEvmQuickSession } from '../lib/pocketQuickApproval'
import type { CirclePocketWallet } from '../models/pocketWallet'

export type PocketSolanaEmailSession = Awaited<ReturnType<typeof connectCircleSolanaEmailWallet>>
const sharedEvmSessions = new Map<string, CircleEvmEmailSession>()
const sharedPendingEvmSessions = new Map<string, Promise<CircleEvmEmailSession>>()
const sharedSolanaSessions = new Map<string, PocketSolanaEmailSession>()
const sharedPocketUnlocks = new Map<string, Promise<PocketWalletUnlock>>()
const sharedSessionRestores = new Map<string, Promise<CircleEvmEmailSession | null>>()

export type PocketWalletUnlock = {
  wallet: CirclePocketWallet
  session: CircleEvmEmailSession
}

function evmSessionKey(email: string, network: Exclude<PocketNetwork, 'solana'>, walletAddress: string) {
  return `${email.trim().toLowerCase()}:${network}:${walletAddress.toLowerCase()}`
}

function solanaSessionKey(email: string, walletAddress: string) {
  return `${email.trim().toLowerCase()}:solana:${walletAddress}`
}

function samePocketWallet(a: { id: string; address: string; blockchain: string }, b: { id: string; address: string; blockchain: string }) {
  return a.id === b.id && a.blockchain === b.blockchain && a.address.toLowerCase() === b.address.toLowerCase()
}

function cacheEvmSession(email: string, session: CircleEvmEmailSession) {
  if (session.arcMainnetWallet?.blockchain === 'ARC') {
    const wallet = session.arcMainnetWallet
    sharedEvmSessions.set(evmSessionKey(email, 'arc', wallet.address), { ...session, chain: 'arc', wallet })
  }
  for (const network of ['ethereum','polygon'] as const) {
    const wallet=session.additionalWallets?.[network]
    if(wallet)sharedEvmSessions.set(evmSessionKey(email,network,wallet.address),{...session,chain:network,wallet})
  }
  if (session.chain === 'arc' && session.wallet.blockchain !== 'ARC') return
  sharedEvmSessions.set(evmSessionKey(email, session.chain, session.wallet.address), session)
  if (session.chain === 'base' || session.chain === 'arbitrum') {
    const topology = session.productionEvmTopology?.wallets
    for (const network of ['base', 'arbitrum'] as const) {
      const wallet = topology?.[network]
      if (wallet) sharedEvmSessions.set(evmSessionKey(email, network, wallet.address), { ...session, chain: network, wallet })
    }
  }
}

export async function restorePocketWalletSession(email: string, webIdentity?: { userId: string; getAccessToken: PocketAccessTokenReader; shouldContinue?: () => boolean }) {
  const key = email.trim().toLowerCase()
  const restoreKey = webIdentity?.userId
    ? `${key}:${webIdentity.userId}:${PRIVY_APP_ID || ''}`
    : key
  // Each browser caller owns its cancellation callback. Credential rotation is
  // already serialized by checkoutCircleSession for the current owner.
  const shareRestore = !webIdentity?.userId || Capacitor.isNativePlatform()
  const pending = shareRestore ? sharedSessionRestores.get(restoreKey) : undefined
  if (pending) return pending
  const request = readPocketSecureWalletSession(email)
    .then(async saved => {
      let session = saved ?? activePocketEvmSession(email, 'base')
      if (!session && webIdentity?.userId && !Capacitor.isNativePlatform()) {
        const active = webIdentity.shouldContinue ?? (() => true)
        const token = await webIdentity.getAccessToken()
        if (token && active()) {
          const linked = await readPocketWallet({ accessToken: token, network: 'base' })
          const linkedWallet = linked?.wallet
          if (linkedWallet && (linkedWallet.blockchain !== 'BASE' || !isAddress(linkedWallet.address))) throw new Error('The linked Base wallet does not match this account.')
          const restored = await restorePocketBrowserSession(
            { userId: webIdentity.userId, email, walletAppId: PRIVY_APP_ID || '' },
            token,
            'base',
            linkedWallet?.blockchain === 'BASE' && isAddress(linkedWallet.address)
              ? linkedWallet as CircleEvmEmailSession['wallet']
              : undefined,
            active,
          )
          if (restored && !linkedWallet) {
            if (restored.chain !== 'base' || restored.wallet.blockchain !== 'BASE' || !isAddress(restored.wallet.address)) {
              throw new Error('The saved Circle session is not a Base wallet.')
            }
            try {
              await linkPocketWallet({ accessToken: token, network: 'base', circleUserToken: restored.userToken, wallet: restored.wallet })
            } catch (reason) {
              const concurrentLink = await readPocketWallet({ accessToken: token, network: 'base' }).catch(() => null)
              if (!concurrentLink?.wallet || !samePocketWallet(concurrentLink.wallet, restored.wallet)) throw reason
            }
            const confirmed = await readPocketWallet({ accessToken: token, network: 'base' })
            if (!confirmed?.wallet || !samePocketWallet(confirmed.wallet, restored.wallet)) {
              throw new Error('Pocket could not confirm the restored Base wallet.')
            }
          }
          session = restored ?? null
        }
      }
      if (session) cacheEvmSession(email, session)
      return session
    })
    .finally(() => { if (shareRestore) sharedSessionRestores.delete(restoreKey) })
  if (shareRestore) sharedSessionRestores.set(restoreKey, request)
  return request
}

export function activePocketSolanaSession(email:string,address:string) {
  return sharedSolanaSessions.get(solanaSessionKey(email,address)) ?? null
}

/** Restore authentication for background reconciliation without opening sign-in or approval. */
export async function restorePocketSolanaSession(email:string,address:string) {
  const existing=activePocketSolanaSession(email,address)
  if(existing)return existing
  const authentication=await restorePocketWalletSession(email)
  if(!authentication)return null
  const session=await resumeCircleSolanaEmailWallet(authentication,address)
  if(session.wallet.address!==address)throw new Error('The restored wallet does not match this transfer.')
  sharedSolanaSessions.set(solanaSessionKey(email,address),session)
  return session
}

export function activePocketEvmSession(
  email: string,
  network: Exclude<PocketNetwork, 'solana'>,
  walletAddress?: string,
) {
  if (walletAddress) return sharedEvmSessions.get(evmSessionKey(email, network, walletAddress)) ?? null
  const prefix = `${email.trim().toLowerCase()}:${network}:`
  return Array.from(sharedEvmSessions.entries()).find(([key]) => key.startsWith(prefix))?.[1] ?? null
}

export async function connectFreshEvmSession(
  email: string,
  network: Exclude<PocketNetwork, 'solana'>,
  walletAddress: string,
  getAccessToken: PocketAccessTokenReader,
) {
  const stored = await restorePocketWalletSession(email)
  const secured = stored ? secureSessionForNetwork(stored, network, walletAddress) : null
  if (secured) return secured
  if (stored) {
    const token = await getAccessToken()
    if (!token) throw new PocketWalletSessionRecoveryRequiredError('Sign in again to restore your updated wallets.')
    const restored = await restoreActivatedCircleEvmSession(stored, token)
    const matching = secureSessionForNetwork(restored, network, walletAddress)
    if (!matching) throw new PocketWalletSessionRecoveryRequiredError('The updated session does not match this Pocket wallet.')
    await savePocketSecureWalletSession(email, restored)
    cacheEvmSession(email, restored)
    return matching
  }
  if (await pocketQuickApprovalCredentialSaved(email)) {
    const migrated = await readPocketEvmQuickSession(email, network, walletAddress, { allowDisabled: true })
    if (migrated) {
      await savePocketSecureWalletSession(email, migrated)
      cacheEvmSession(email, migrated)
      return migrated
    }
  }
  throw new PocketWalletSessionRecoveryRequiredError()
}

type PocketAccessTokenReader = () => Promise<string | null>

type EnsurePocketWalletDependencies = {
  privyEnabled: boolean
  canUseEvm: typeof canUseCircleEvmEmailWallet
  canUseSolana: typeof canUseCircleSolanaEmailWallet
  readWallet: typeof readPocketWallet
  connectEvm: typeof connectCircleEvmEmailWallet
  connectSolana: typeof connectCircleSolanaEmailWallet
  linkWallet: typeof linkPocketWallet
}

const defaultDependencies: EnsurePocketWalletDependencies = {
  privyEnabled: PRIVY_AUTH_ENABLED,
  canUseEvm: canUseCircleEvmEmailWallet,
  canUseSolana: canUseCircleSolanaEmailWallet,
  readWallet: readPocketWallet,
  connectEvm: connectCircleEvmEmailWallet,
  connectSolana: connectCircleSolanaEmailWallet,
  linkWallet: linkPocketWallet,
}

export async function ensurePocketWallet({
  network,
  authenticated,
  email,
  getAccessToken,
  shouldContinue = () => true,
  onEvmSession,
  onSolanaSession,
  freshCircleLogin = false,
}: {
  network: PocketNetwork
  authenticated: boolean
  email: string
  getAccessToken: PocketAccessTokenReader
  shouldContinue?: () => boolean
  freshCircleLogin?: boolean
  onEvmSession?: (session: CircleEvmEmailSession) => void | Promise<void>
  onSolanaSession?: (session: PocketSolanaEmailSession) => void
}, dependencies: EnsurePocketWalletDependencies = defaultDependencies): Promise<CirclePocketWallet | null> {
  if (!dependencies.privyEnabled) throw new Error('Circle Pocket requires Privy email sign-in.')
  if (!authenticated) throw new Error('Sign in with email to open Circle Pocket.')
  if (!email) throw new Error('Sign in with an email account to open Circle Pocket.')
  if (network === 'solana' && !dependencies.canUseSolana()) throw new Error('Circle Solana wallet is not configured.')
  if (network !== 'solana' && !dependencies.canUseEvm(network)) throw new Error(`${CHAIN_META[network].label} Circle wallet is not configured.`)

  const accessToken = await getAccessToken()
  if (!accessToken) throw new Error('Email session is not ready. Sign in again and retry.')
  const existing = await dependencies.readWallet({ accessToken, network })
  if (!shouldContinue()) return null
  if (existing?.wallet.address) {
    return {
      address: existing.wallet.address,
      walletId: existing.wallet.id,
      blockchain: existing.wallet.blockchain,
      updatedAt: existing.updatedAt,
    }
  }

  if (network === 'solana') {
    const storedSession = await restorePocketWalletSession(email)
    const session = storedSession
      ? await resumeCircleSolanaEmailWallet(storedSession)
      : await dependencies.connectSolana(email)
    if (!shouldContinue()) return null
    onSolanaSession?.(session)
    const linked = await dependencies.linkWallet({
      accessToken,
      network,
      circleUserToken: session.userToken,
      wallet: session.wallet,
    })
    return {
      address: session.wallet.address,
      walletId: session.wallet.id,
      blockchain: session.wallet.blockchain,
      updatedAt: linked?.link?.updatedAt,
    }
  }

  const storedSession = freshCircleLogin ? null : await restorePocketWalletSession(email)
  const storedWallet = storedSession?.chain === network
    ? storedSession.wallet
    : network === 'base' || network === 'arbitrum'
      ? storedSession?.productionEvmTopology?.wallets?.[network]
      : null
  const resumedSession = storedSession && storedWallet
    ? secureSessionForNetwork(storedSession, network as Exclude<PocketNetwork, 'solana'>, storedWallet.address)
    : null
  const mainnetSession = network === 'arc' ? await restorePocketWalletSession(email) : null
  const additionalSession = !resumedSession && (network==='ethereum'||network==='polygon') ? await resumeCircleAdditionalEvmWallet(storedSession ?? await dependencies.connectEvm(email,'base'),network,accessToken) : null
  const session = resumedSession ?? additionalSession ?? (mainnetSession && mainnetSession.wallet.blockchain !== 'ARC-TESTNET' ? await resumeCircleArcMainnetWallet(mainnetSession) : await dependencies.connectEvm(email, network))
  if (!shouldContinue()) return null
  await onEvmSession?.(session)
  const productionWallets = session.productionEvmTopology?.wallets
  const linkTargets = (network === 'base' || network === 'arbitrum') && productionWallets?.base && productionWallets.arbitrum
    ? ([['base', productionWallets.base], ['arbitrum', productionWallets.arbitrum]] as const)
    : ([[network, session.wallet]] as const)
  const linkedRecords = await Promise.all(linkTargets.map(([targetNetwork, wallet]) => dependencies.linkWallet({
    accessToken,
    network: targetNetwork,
    circleUserToken: session.userToken,
    wallet,
  })))
  const linked = linkedRecords[linkTargets.findIndex(([targetNetwork]) => targetNetwork === network)] ?? linkedRecords.find(Boolean)
  return {
    address: session.wallet.address,
    walletId: session.wallet.id,
    blockchain: session.wallet.blockchain,
    updatedAt: linked?.link?.updatedAt,
  }
}

async function unlockPocketBaseWalletOnce({
  authenticated,
  email,
  getAccessToken,
  privyUserId,
  onCircleSession,
  forceReconnect = false,
  shouldContinue = () => true,
}: {
  authenticated: boolean
  email: string
  getAccessToken: PocketAccessTokenReader
  privyUserId?: string
  onCircleSession?: () => void
  forceReconnect?: boolean
  shouldContinue?: () => boolean
}) {
  let approvedSession: CircleEvmEmailSession | null = null
  const retainCircleSession = async (session: CircleEvmEmailSession) => {
    approvedSession = session
    if (!shouldContinue()) return
    await savePocketSecureWalletSession(email, session)
    cacheEvmSession(email, session)
    if (shouldContinue() && privyUserId && !Capacitor.isNativePlatform()) {
      await savePocketBrowserSession({ userId: privyUserId, email, walletAppId: PRIVY_APP_ID || '' }, session)
    }
    if (shouldContinue()) onCircleSession?.()
  }
  const wallet = await ensurePocketWallet({
    network: 'base',
    freshCircleLogin: forceReconnect,
    authenticated,
    email,
    getAccessToken,
    shouldContinue,
    onEvmSession: retainCircleSession,
  })
  if (!wallet || !shouldContinue()) throw new Error('Circle wallet unlock did not complete.')
  if (forceReconnect) await deletePocketSecureWalletSession(email)
  const storedSession = approvedSession || forceReconnect ? null : await restorePocketWalletSession(email)
  const secured = storedSession ? secureSessionForNetwork(storedSession, 'base', wallet.address) : null
  let session = approvedSession ?? secured ?? storedSession
  if (!session) {
    const expectedWallet = !Capacitor.isNativePlatform() && wallet.walletId && wallet.blockchain
      ? { id: wallet.walletId, address: wallet.address as `0x${string}`, blockchain: wallet.blockchain }
      : undefined
    session = await connectCircleEvmEmailWallet(email, 'base', {
      ...(expectedWallet ? {
        expectedWallet,
        getAccessToken,
        onSession: async (pendingSession: CircleEvmEmailSession) => {
          if (!shouldContinue() || !privyUserId) return
          // Save renewal credentials only. The in-memory unlocked cache is
          // populated after the server verifies the wallet binding.
          await savePocketBrowserSession({ userId: privyUserId, email, walletAppId: PRIVY_APP_ID || '' }, pendingSession)
          onCircleSession?.()
        },
      } : {}),
    })
  }
  if (shouldContinue() && privyUserId && !Capacitor.isNativePlatform()) {
    // Retain the verified Circle session before later wallet-link checks can fail.
    const persist = storedSession ? updatePocketBrowserSession : savePocketBrowserSession
    await persist({ userId: privyUserId, email, walletAppId: PRIVY_APP_ID || '' }, session)
  }
  if (shouldContinue()) onCircleSession?.()
  if (!shouldContinue()) throw new Error('Wallet setup cancelled.')
  if (session.wallet.address.toLowerCase() !== wallet.address.toLowerCase() || (wallet.walletId && session.wallet.id !== wallet.walletId)) {
    const token = await getAccessToken()
    if (!token) throw new PocketWalletSessionRecoveryRequiredError('Sign in again to restore your updated wallets.')
    const restored = await restoreActivatedCircleEvmSession(session, token)
    const matching = secureSessionForNetwork(restored, 'base', wallet.address)
    if (!matching || (wallet.walletId && matching.wallet.id !== wallet.walletId)) throw new PocketWalletSessionRecoveryRequiredError('The updated session does not match this Pocket wallet.')
    session = matching
  }
  if (session.wallet.address.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error('The unlocked Circle wallet does not match this Pocket account.')
  }
  await savePocketSecureWalletSession(email, session)
  cacheEvmSession(email, session)
  return { wallet, session }
}

export async function unlockPocketBaseWallet(params: {
  authenticated: boolean
  email: string
  privyUserId?: string
  getAccessToken: PocketAccessTokenReader
  shouldContinue?: () => boolean
}) {
  const key = `${params.email.trim().toLowerCase()}:${params.privyUserId || 'native'}`
  const pending = sharedPocketUnlocks.get(key)
  if (pending) return pending
  const request = unlockPocketBaseWalletOnce(params).then(async unlocked => {
    if (params.privyUserId && !Capacitor.isNativePlatform()) {
      await updatePocketBrowserSession({ userId: params.privyUserId, email: params.email, walletAppId: PRIVY_APP_ID || '' }, unlocked.session)
    }
    return unlocked
  })
    .finally(() => sharedPocketUnlocks.delete(key))
  sharedPocketUnlocks.set(key, request)
  return request
}

const sharedWalletPreparation = new Map<string, { work: Promise<CircleEvmEmailSession>; active: () => boolean }>()
export async function preparePocketWalletsAfterSignIn(params: {
  email: string; getAccessToken: PocketAccessTokenReader; session: CircleEvmEmailSession; privyUserId?: string; shouldContinue?: () => boolean
}): Promise<CircleEvmEmailSession> {
  const owner = balanceOwner(params.email)
  const active = params.shouldContinue ?? (() => true)
  if (!active()) throw new Error('Wallet setup cancelled.')
  // A retained session that already covers the verified local wallet set can
  // open immediately. Normal balance/link refresh still runs quietly.
  const cachedWallets = readCachedPocketBalance(owner)?.wallets
  if (cachedWallets?.solana?.address && cachedWallets.solana.walletId &&
      (['base', 'arbitrum', 'arc', 'ethereum', 'polygon'] as const).every(network => {
        const wallet = cachedWallets[network]
        return wallet?.walletId && secureSessionForNetwork(params.session, network, wallet.address)?.wallet.id === wallet.walletId
      })) return params.session
  const pending = sharedWalletPreparation.get(owner)
  if (pending) {
    try { return await pending.work } catch (error) {
      if (pending.active() || !active()) throw error
      return preparePocketWalletsAfterSignIn(params)
    }
  }
  const work = (async () => {
    const token = await params.getAccessToken()
    if (!token || !active()) throw new Error('Sign in again to finish wallet setup.')
    const result = await preparePocketWalletNetworks(params.session, {
      read: () => readPocketWallets({ accessToken: token }),
      evm: resumeCircleProductionEvmWallet,
      arc: resumeCircleArcMainnetWallet,
      additional: (session,chain) => resumeCircleAdditionalEvmWallet(session,chain,token),
      solana: resumeCircleSolanaEmailWallet,
      link: (network, candidate) => linkPocketWallet({ accessToken: token, network, circleUserToken: candidate.userToken, wallet: candidate.wallet }),
      save: complete => savePocketSecureWalletSession(params.email, complete),
    }, active)
    if (!active()) throw new Error('Wallet setup cancelled.')
    cacheEvmSession(params.email, result.session)
    if (params.privyUserId && !Capacitor.isNativePlatform()) {
      await updatePocketBrowserSession({ userId: params.privyUserId, email: params.email, walletAppId: PRIVY_APP_ID || '' }, result.session)
    }
    if (result.session.arcMainnetWallet) cacheEvmSession(params.email, { ...result.session, chain: 'arc', wallet: result.session.arcMainnetWallet })
    sharedSolanaSessions.set(solanaSessionKey(params.email, result.solana.wallet.address), result.solana as PocketSolanaEmailSession)
    const previous = readCachedPocketBalance(owner)?.wallets
    if (JSON.stringify(previous) !== JSON.stringify(result.wallets)) await replacePocketBalanceWallets(owner, result.wallets)
    return result.session
  })().finally(() => sharedWalletPreparation.delete(owner))
  sharedWalletPreparation.set(owner, { work, active })
  return work
}

export async function reconnectPocketBaseWallet(params: {
  requireOtp?: boolean
  prepareAdditionalWallets?: boolean
  onCircleSession?: () => void
  authenticated: boolean
  email: string
  privyUserId?: string
  getAccessToken: PocketAccessTokenReader
  shouldContinue?: () => boolean
}) {
  // Retry an interrupted setup with the retained session, without another OTP.
  const retained = params.requireOtp ? null : await restorePocketWalletSession(params.email, { userId: params.privyUserId || '', getAccessToken: params.getAccessToken, shouldContinue: params.shouldContinue })
  const unlocked = await unlockPocketBaseWalletOnce({ ...params, forceReconnect: !retained })
  if (params.privyUserId && !Capacitor.isNativePlatform()) {
    await updatePocketBrowserSession({ userId: params.privyUserId, email: params.email, walletAppId: PRIVY_APP_ID || '' }, unlocked.session)
  }
  if (params.prepareAdditionalWallets === false) return unlocked
  const session = await preparePocketWalletsAfterSignIn({ ...params, session: unlocked.session })
  return { ...unlocked, session }
}

export default function usePocketWalletController({
  authenticated,
  email,
  getAccessToken,
  onWalletReady,
}: {
  authenticated: boolean
  email: string
  getAccessToken: PocketAccessTokenReader
  onWalletReady?: (network: PocketNetwork, wallet: CirclePocketWallet) => void
}) {
  const [evmSession, setEvmSession] = useState<CircleEvmEmailSession | null>(null)
  const evmSessionRef = useRef<CircleEvmEmailSession | null>(null)
  const [solanaSession, setSolanaSession] = useState<PocketSolanaEmailSession | null>(null)
  const {user}=usePrivy()
  const ownerKey=authenticated&&user?.id?user.id+':'+email:''
  const activeOwner=useRef(ownerKey);activeOwner.current=ownerKey
  useEffect(()=>{activeOwner.current=ownerKey;return()=>{activeOwner.current=''}},[ownerKey])

  const ensureWallet = useCallback(async (
    network: PocketNetwork,
    options: { shouldContinue?: () => boolean } = {},
  ) => {
    const wallet = await ensurePocketWallet({
      network,
      authenticated,
      email,
      getAccessToken,
      shouldContinue: options.shouldContinue,
      onEvmSession: async session => {
        evmSessionRef.current = session
        setEvmSession(session)
        await savePocketSecureWalletSession(email, session)
        cacheEvmSession(email, session)
      },
      onSolanaSession: session => {
        setSolanaSession(session)
        sharedSolanaSessions.set(solanaSessionKey(email, session.wallet.address), session)
      },
    })
    if (wallet) onWalletReady?.(network, wallet)
    return wallet
  }, [authenticated, email, getAccessToken, onWalletReady])

  const getEvmSession = useCallback(async (
    network: Exclude<PocketNetwork, 'solana'>,
    walletAddress: string,
    options: { allowSharedSession?: boolean } = { allowSharedSession: true },
  ) => {
    const currentSession = evmSessionRef.current ?? evmSession
    const key = evmSessionKey(email, network, walletAddress)
    if (options.allowSharedSession) {
      if (currentSession && currentSession.chain === network && currentSession.wallet.address.toLowerCase() === walletAddress.toLowerCase()) return currentSession
      const shared = activePocketEvmSession(email, network, walletAddress)
      if (shared) return shared
    }
    const pending = sharedPendingEvmSessions.get(key)
    if (pending) return pending
    const request = (async()=>{
      if(!Capacitor.isNativePlatform()&&user?.id){
        const token=await getAccessToken()
        if(!token)throw new PocketWalletSessionRecoveryRequiredError('Sign in again to reconnect your wallet.')
        const linked=await readPocketWallet({accessToken:token,network})
        if(!linked||!isAddress(linked.wallet.address)||linked.wallet.address.toLowerCase()!==walletAddress.toLowerCase())throw new PocketWalletSessionRecoveryRequiredError('Your wallet could not be verified.')
        const restored=await restorePocketBrowserSession({userId:user.id,email,walletAppId:PRIVY_APP_ID||''},token,network,{...linked.wallet,address:linked.wallet.address},()=>!!ownerKey&&activeOwner.current===ownerKey)
        if(restored)return restored
      }
      return connectFreshEvmSession(email, network, walletAddress, getAccessToken)
    })()
      .then(session => {
        if(!ownerKey||activeOwner.current!==ownerKey)throw Error('Your account changed. Sign in again.')
        evmSessionRef.current = session
        setEvmSession(session)
        cacheEvmSession(email, session)
        return session
      })
      .finally(() => sharedPendingEvmSessions.delete(key))
    sharedPendingEvmSessions.set(key, request)
    return request
  }, [email, evmSession, getAccessToken, user?.id, ownerKey])

  const reconnectEvmSession=useCallback(async(network:Exclude<PocketNetwork,'solana'>,wallet:CirclePocketWallet)=>{
    const active=()=>!!ownerKey&&activeOwner.current===ownerKey
    if(!active())throw Error('Sign in again to reconnect your wallet.')
    const restored=await prepareBrowserWalletSession({chain:network,email,wallet,getAccessToken,active,restore:()=>getEvmSession(network,wallet.address,{allowSharedSession:false})})
    if(!active())throw Error('Your account changed. Sign in again.')
    await savePocketSecureWalletSession(email,restored)
    if(!active())throw Error('Your account changed. Sign in again.')
    if(user?.id&&!Capacitor.isNativePlatform())await savePocketBrowserSession({userId:user.id,email,walletAppId:PRIVY_APP_ID||''},restored)
    cacheEvmSession(email,restored);evmSessionRef.current=restored;setEvmSession(restored)
  },[email,getAccessToken,getEvmSession,ownerKey,user?.id])

  const getSolanaSession = useCallback(async (walletAddress: string) => {
    if (solanaSession?.wallet.address === walletAddress) return solanaSession
    const shared = sharedSolanaSessions.get(solanaSessionKey(email, walletAddress))
    if (shared) return shared
    const activeAuthentication = activePocketEvmSession(email, 'base')
    const authentication = activeAuthentication ?? await restorePocketWalletSession(email, {
      userId: user?.id || '',
      getAccessToken,
      shouldContinue: () => !!ownerKey && activeOwner.current === ownerKey,
    })
    const session = authentication
      ? await resumeCircleSolanaEmailWallet(authentication, walletAddress)
      : await connectCircleSolanaEmailWallet(email)
    setSolanaSession(session)
    sharedSolanaSessions.set(solanaSessionKey(email, walletAddress), session)
    return session
  }, [email, getAccessToken, ownerKey, solanaSession, user?.id])

  return { ensureWallet, getEvmSession, getSolanaSession, reconnectEvmSession }
}
