import type {PocketPendingBridge} from './pocketPendingBridge'

/** Only resume Cash's own unfinished transfers; ordinary bridges/payments stay separate. */
export function pendingCashTopUp(records: readonly PocketPendingBridge[]) {
  return records.filter(record => record.purpose === 'cash' && record.destination === 'base' &&
    !record.funding && record.progress !== 'completed' && record.progress !== 'failed')
    .sort((a, b) => a.createdAt - b.createdAt)[0] ?? null
}

/** Conservative integer arithmetic: Max must never round a debit above the balance. */
export function cashTopUpMax(balance: number, fee: string | undefined) {
  if (!Number.isFinite(balance) || balance <= 0 || !Number.isSafeInteger(Math.floor(balance * 1e6))) return ''
  if (fee !== undefined && !/^\d+(?:\.\d{1,6})?$/.test(fee)) return ''
  const [whole, fraction = ''] = (fee ?? '0').split('.')
  const available = BigInt(Math.floor(balance * 1e6)) - BigInt(whole) * 1_000_000n - BigInt(fraction.padEnd(6, '0'))
  return available > 0n ? `${available / 1_000_000n}.${String(available % 1_000_000n).padStart(6, '0')}` : ''
}
