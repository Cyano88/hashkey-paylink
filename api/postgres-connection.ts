import type { Pool } from 'pg'

export function isDatabaseDisconnect(reason: unknown) {
  if (!(reason instanceof Error)) return false
  const code = (reason as Error & {code?:string}).code || ''
  return /^(?:08[0-9A-Z]{3}|57P0[123]|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT)$/.test(code)
    || /connection terminated|connection ended unexpectedly|client has encountered a connection error|connection timeout|timeout exceeded when trying to connect/i.test(reason.message)
}

// pg-pool forwards idle errors to Pool. A checked-out transaction instead
// emits on Client, including between statements while waiting on a provider.
// Keep query rejection and pg's eviction of broken connections intact.
export function monitorPostgres(pool: Pool | null, store: string) {
  if (!pool) return
  const reported = new WeakSet<Error>()
  const report = (error: Error) => {
    if (reported.has(error)) return
    reported.add(error)
    console.error('[postgres]', store, isDatabaseDisconnect(error) ? 'connection lost' : 'connection error')
  }
  pool.on('error', report)
  pool.on('connect', client => { client.on('error', report) })
}
