import {approvePocketSigningRetry} from '../lib/pocketPaymentApproval'
import {readSolanaBridgeReservation} from '../lib/pocketSolanaBridge'
import {recoverCircleEvmBridgeChallenge} from '../../lib/circleEvmEmailWallet'
import {readCircleEvmBridgeReservation} from '../../lib/circleEvmEmailWallet'
import {applyPocketBridgeReservation} from '../lib/pocketBridgeReservation'
import {activePocketEvmSession,restorePocketWalletSession} from '../controllers/usePocketWalletController'
import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { readPendingPocketBridges, readPocketBridgeStatus, recordPocketBridge } from '../api/pocketBridgeClient'
import { executeCircleEvmEmailChallenge, readCircleEvmBridgeChallenge, reconcileCircleEvmEmailWithdraw, type CircleEvmEmailSession } from '../../lib/circleEvmEmailWallet'
import { POCKET_BRIDGES_UPDATED, bridgeProgressFromProvider, parsePocketPendingBridge, readPocketBridgeTransfers, savePocketBridgeTransfer, type PocketPendingBridge } from '../lib/pocketPendingBridge'
import { mergePocketBridgeActivity } from '../lib/pocketBridgeActivity'
import type { PocketActivityRow } from '../models/pocketActivity'
import {PocketRecoverySchedule} from '../lib/pocketRecoverySchedule'
import {refreshPocketWalletSnapshot} from './usePocketWallets'

export default function usePocketBridgeActivity(input: {
  owner: string
  authenticated: boolean
  rows: PocketActivityRow[]
  getAccessToken(): Promise<string | null>
  getEvmSession(network: 'base' | 'arbitrum' | 'arc' | 'ethereum' | 'polygon', address: string): Promise<CircleEvmEmailSession>
}) {
  const current = useRef(input)
  current.current = input
  const [transfers, setTransfers] = useState<PocketPendingBridge[]>([])
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [checkingIds, setCheckingIds] = useState<string[]>([])
  const checking = useRef(new Set<string>())
  const syncing = useRef(false)
  const schedule=useRef(new PocketRecoverySchedule()),nextRemoteSync=useRef(0)
  const [storageError, setStorageError] = useState('')
  const reload = useCallback(() => {
    if (!input.authenticated || !input.owner) { setTransfers([]); return }
    try { setTransfers(readPocketBridgeTransfers(input.owner, localStorage)); setStorageError('') }
    catch { setStorageError('Some bridge details could not be loaded. Contact support before repeating an unfinished transfer.') }
  }, [input.owner, input.authenticated])
  const check = useCallback(async (record: PocketPendingBridge, interactive = true) => {
    const owner = current.current.owner
    const key = owner + ':' + record.id
    if (!owner || checking.current.has(key) || record.progress === 'failed') return
    if(!interactive&&!schedule.current.ready(key))return
    checking.current.add(key)
    setCheckingIds([...checking.current])
    let active = record
    try {
      const token = await current.current.getAccessToken()
      if (current.current.owner !== owner) return
      if (!token) throw new Error('Sign in again to check this transfer.')
      if(active.source==='solana'&&!active.reservationReleased){
        const recovered=await readSolanaBridgeReservation(active.id,token)
        if(current.current.owner!==owner)return
        active=applyPocketBridgeReservation(active,recovered);savePocketBridgeTransfer(owner,active,localStorage)
        if(active.progress==='failed')return
      }
      if(active.walletAddress&&active.source!=='solana'&&!active.reservationReleased){
        if(!activePocketEvmSession(owner,active.source,active.walletAddress))await restorePocketWalletSession(owner)
        const session=activePocketEvmSession(owner,active.source,active.walletAddress)??(interactive?await current.current.getEvmSession(active.source,active.walletAddress):null)
        if(session){
          const recovered=await readCircleEvmBridgeReservation(session,active.id,token)
          if(current.current.owner!==owner)return
          active=applyPocketBridgeReservation(active,recovered);savePocketBridgeTransfer(owner,active,localStorage)
          if(active.progress==='failed')return
        }else if(active.managedReservation)return
      }
      if (active.walletAddress && active.source !== 'solana' && !active.txHash) {
        if(!activePocketEvmSession(owner,active.source,active.walletAddress))await restorePocketWalletSession(owner)
        const session = activePocketEvmSession(owner, active.source, active.walletAddress) ?? (interactive ? await current.current.getEvmSession(active.source, active.walletAddress) : null)
        if (!session) return
        if (current.current.owner !== owner) return
        if(!active.challengeId){
          const challengeId=await recoverCircleEvmBridgeChallenge(session,active.id,token)
          if(current.current.owner!==owner)return
          if(!challengeId)return
          active={...active,challengeId};savePocketBridgeTransfer(owner,active,localStorage)
        }
        const challengeId=active.challengeId!
        const outcome = await readCircleEvmBridgeChallenge(session, challengeId)
        if (current.current.owner !== owner) return
        if (!active.managedReservation&&(outcome.failedWithoutTransaction || outcome.sourceFailed)) {
          savePocketBridgeTransfer(owner, { ...active, progress: 'failed', approvalCancelled:outcome.failedWithoutTransaction,awaitingApproval:false }, localStorage)
          setMessages(value => ({ ...value, [record.id]: 'The source transfer did not complete. You can start a new bridge.' }))
          return
        }
        if(active.awaitingApproval!==!!outcome.awaitingApproval){active={...active,awaitingApproval:!!outcome.awaitingApproval};savePocketBridgeTransfer(owner,active,localStorage)}
        if(!interactive&&outcome.awaitingApproval){schedule.current.success(key,'awaiting_approval',true);return}
        let resumed:Awaited<ReturnType<typeof executeCircleEvmEmailChallenge>>|null=null
        try{
          if(interactive&&outcome.awaitingApproval){await approvePocketSigningRetry();resumed=await executeCircleEvmEmailChallenge({session,challengeId,timeoutMs:60_000,approval:{asset:'USDC',amount:active.amount,purpose:active.purpose==='cash'?'cash':'bridge'}})}
        }catch(reason){
          if(isPocketApprovalCancelled(reason)){
            const verified=await readCircleEvmBridgeChallenge(session,challengeId)
            if(current.current.owner!==owner)return
            if(!active.managedReservation&&(verified.failedWithoutTransaction||verified.awaitingApproval)){
              savePocketBridgeTransfer(owner,{...active,progress:'failed',approvalCancelled:true,awaitingApproval:false},localStorage)
              setMessages(value=>({...value,[record.id]:''}));return
            }
          }
          throw reason
        }
        const result = outcome.txHash||resumed?.transactionHash ? {txHash:outcome.txHash||resumed?.transactionHash} : await reconcileCircleEvmEmailWithdraw({ session, challengeId, timeoutMs: 5_000 })
        if (current.current.owner !== owner) return
        if(active.managedReservation){
          const verified=await readCircleEvmBridgeReservation(session,active.id,token)
          if(current.current.owner!==owner)return
          active=applyPocketBridgeReservation(active,verified);savePocketBridgeTransfer(owner,active,localStorage)
          if(active.progress==='failed')return
        }else if (result.txHash) { active = { ...active, txHash: result.txHash, progress: 'submitted',awaitingApproval:false }; savePocketBridgeTransfer(owner, active, localStorage) }
      }
      if (!active.txHash) {
        schedule.current.failure(key)
        if (interactive) setMessages(value => ({ ...value, [record.id]: 'The submission result is not known yet. Check again or contact support before repeating this transfer.' }))
        return
      }
      const status = await readPocketBridgeStatus({ accessToken: token, source: active.source, txHash: active.txHash })
      if (current.current.owner !== owner) return
      const progress = bridgeProgressFromProvider(status.status || 'pending', status.sourceConfirmed)
      if(progress==='completed'&&record.progress!=='completed')void refreshPocketWalletSnapshot({email:owner,getAccessToken:current.current.getAccessToken}).catch(()=>{})
      schedule.current.success(key,progress+':'+(status.destinationTxHash||''),false,Date.now(),Date.now()-record.createdAt<120_000,true)
      const changed=!active.historySynced||active.progress!==progress||(!active.sourceConfirmed&&!!status.sourceConfirmed)||!!status.destinationTxHash&&status.destinationTxHash!==active.destinationTxHash
      active = { ...active, progress, historySynced: false, sourceConfirmed: Boolean(active.sourceConfirmed || status.sourceConfirmed), destinationTxHash: status.destinationTxHash || active.destinationTxHash }
      if(changed){savePocketBridgeTransfer(owner, active, localStorage)
       await recordPocketBridge({ accessToken: token, ...active, txHash: active.txHash!, status: progress === 'completed' ? 'completed' : 'submitted' })
       if (current.current.owner === owner) savePocketBridgeTransfer(owner, { ...active, historySynced: true }, localStorage)}
      if (current.current.owner === owner) setMessages(value => ({ ...value, [record.id]: progress === 'needs_attention' ? 'The source transfer may have succeeded, but delivery needs attention. Contact support; do not resend this transfer.' : '' }))
    } catch (reason) {
      schedule.current.failure(key)
      // An unavailable status service never changes the transfer to failed.
      if (current.current.owner === owner && interactive) setMessages(value => ({ ...value, [record.id]: 'Status is temporarily unavailable. Your bridge is saved; check again shortly.' }))
    } finally {
      checking.current.delete(key)
      setCheckingIds([...checking.current])
      if (current.current.owner === owner) reload()
    }
  }, [reload])
  const cancel = useCallback(async (record:PocketPendingBridge) => {
    const owner=current.current.owner,key=owner+':'+record.id
    if(!owner)return
    // Closing during an automatic status read must not silently discard the
    // cancellation request. Wait for that read, then verify the latest record.
    const deadline=Date.now()+15_000
    while(checking.current.has(key)&&current.current.owner===owner&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50))
    if(current.current.owner!==owner)return
    if(checking.current.has(key)){setMessages(value=>({...value,[record.id]:'The submission is still being checked. Please wait before cancelling.'}));return}
    checking.current.add(key);setCheckingIds([...checking.current])
    try{
      const latest=readPocketBridgeTransfers(owner,localStorage).find(r=>r.id===record.id)
      if(!latest||latest.approvalCancelled)return
      if(latest.txHash||latest.sourceConfirmed||latest.progress==='completed')throw Error('This transfer is already processing. You can close this sheet.')
      if(!latest.challengeId||!latest.walletAddress||latest.source==='solana')throw Error('The submission is still being checked. Please wait before cancelling.')
      await restorePocketWalletSession(owner)
      const session=activePocketEvmSession(owner,latest.source,latest.walletAddress)
      if(!session)throw Error('Reconnect your wallet to cancel this approval.')
      const accessToken=await current.current.getAccessToken()
      if(!accessToken)throw Error('Sign in again to check this approval.')
      const reservation=await readCircleEvmBridgeReservation(session,latest.id,accessToken)
      if(current.current.owner!==owner)return
      if(reservation.managed){
        const reconciled=applyPocketBridgeReservation(latest,reservation);savePocketBridgeTransfer(owner,reconciled,localStorage)
        setMessages(value=>({...value,[record.id]:reconciled.progress==='failed'?'':'The wallet confirmation is still pending. Closing this sheet does not cancel a submitted approval.'}));return
      }
      const outcome=await readCircleEvmBridgeChallenge(session,latest.challengeId)
      if(current.current.owner!==owner)return
      if(outcome.awaitingApproval||outcome.failedWithoutTransaction){
        savePocketBridgeTransfer(owner,{...latest,progress:'failed',approvalCancelled:true,awaitingApproval:false},localStorage)
        setMessages(value=>({...value,[record.id]:''}));return
      }
      if(outcome.txHash)savePocketBridgeTransfer(owner,{...latest,txHash:outcome.txHash,progress:'submitted',awaitingApproval:false},localStorage)
      setMessages(value=>({...value,[record.id]:outcome.transactionId||outcome.txHash?'This transfer is already processing. You can close this sheet.':'The submission is still being checked. Please wait before cancelling.'}))
    }catch(reason){if(current.current.owner===owner)setMessages(value=>({...value,[record.id]:reason instanceof Error?reason.message:'Could not confirm cancellation. Please try again.'}))}
    finally{checking.current.delete(key);setCheckingIds([...checking.current]);if(current.current.owner===owner)reload()}
  },[reload])
  const sync = useCallback(async () => {
    if (syncing.current || !input.authenticated || !input.owner || document.visibilityState !== 'visible') return
    syncing.current = true
    const owner = input.owner
    const remote = (async()=>{try {
      if(Date.now()>=nextRemoteSync.current){nextRemoteSync.current=Date.now()+60000
       const token = await input.getAccessToken()
       if (!token || current.current.owner !== owner) throw new Error('Session changed')
       const records = await readPendingPocketBridges({ accessToken: token })
       if (current.current.owner !== owner) throw new Error('Session changed')
       for (const raw of records) savePocketBridgeTransfer(owner, parsePocketPendingBridge(raw), localStorage)}
    } catch { /* Local transfers still recover when the activity service is down. */ }
    finally {if(current.current.owner===owner)reload()}})()
    void remote
    try {
      if (current.current.owner !== owner) return
      const records = readPocketBridgeTransfers(owner, localStorage)
      const pending=records.filter(record=>(record.txHash||record.challengeId||record.walletAddress)&&record.progress!=='failed'&&!(record.progress==='completed'&&record.historySynced&&record.reservationReleased!==false)).sort((a,b)=>b.createdAt-a.createdAt)
      // A slow history lookup or older transfer must not hold up the active one.
      await Promise.all(Array.from({length:Math.min(3,pending.length)},async()=>{
        while(pending.length&&current.current.owner===owner){const record=pending.shift();if(record)await check(record,false)}
      }))
    } catch { /* reload reports corrupt local records without claiming failure. */ }
    finally { syncing.current = false; if (current.current.owner === owner) reload() }
  }, [input.authenticated, input.owner, input.getAccessToken, check, reload])
  useEffect(() => {
    setTransfers([]); setMessages({}); reload(); void sync()
    const onLocal = () => reload()
    const onFocus = () => { void sync() }
    window.addEventListener(POCKET_BRIDGES_UPDATED, onLocal)
    window.addEventListener('storage', onLocal)
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    const timer = window.setInterval(onFocus, 2_000)
    return () => { clearInterval(timer); window.removeEventListener(POCKET_BRIDGES_UPDATED, onLocal); window.removeEventListener('storage', onLocal); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [reload, sync])
  const rows = useMemo(() => mergePocketBridgeActivity(input.rows, transfers), [input.rows, transfers])
  return { rows, messages, error: storageError, cancel, check: (bridge: PocketPendingBridge) => check(bridge, true), isChecking: (id: string) => checkingIds.includes(input.owner + ':' + id) }
}
