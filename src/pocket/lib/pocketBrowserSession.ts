import type { ArcTradeSessionOwner } from '../../lib/arcTradeSessionPersistence'
import type { CircleEvmEmailSession } from '../../lib/circleEvmEmailWallet'
import { createCheckoutSessionPersistence, saveCheckoutCircleSession, updateCheckoutCircleSession, restoreCheckoutCircleSession, clearCheckoutCircleSession } from '../../lib/checkoutCircleSession'

type Owner = ArcTradeSessionOwner
type RecordEnvelope = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
const databaseName = 'pocket-web-circle-v1'
const ownerKey = (o: Owner) => JSON.stringify([o.walletAppId, o.userId, o.email.toLowerCase()])
let connection: Promise<IDBDatabase> | undefined

function database() {
  if (!connection) connection = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(databaseName, 1)
    req.onupgradeneeded = () => req.result.createObjectStore('sessions')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch(error => { connection = undefined; throw error })
  return connection
}

async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await database()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('sessions', mode)
    const req = run(tx.objectStore('sessions'))
    tx.oncomplete = () => resolve(req.result)
    tx.onabort = () => reject(tx.error ?? new Error('Wallet session storage was interrupted.'))
    tx.onerror = () => reject(tx.error)
  })
}

async function withSession<T>(owner: Owner, action: (sessions: ReturnType<typeof createCheckoutSessionPersistence>) => Promise<T>) {
  const id = ownerKey(owner)
  return navigator.locks.request(databaseName + id, async () => {
    const saved = await transact('readonly', store => store.get(id)) as RecordEnvelope | undefined
    const aad = new TextEncoder().encode(id)
    const entries = new Map<string, string>()
    let dirty = false
    if (saved) {
      try {
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: saved.iv, additionalData: aad }, saved.key, saved.ciphertext)
        for (const [k, v] of JSON.parse(new TextDecoder().decode(plain))) entries.set(k,v)
      } catch {
        // A damaged envelope must not trap this owner in a restore loop.
        entries.clear()
        dirty = true
      }
    }
    const store = {
      get length() { return entries.size }, key: (i: number) => [...entries.keys()][i] ?? null,
      getItem: (k: string) => entries.get(k) ?? null,
      setItem(k: string,v: string) { entries.set(k,v); dirty = true },
      removeItem(k: string) { entries.delete(k); dirty = true },
    }
    async function flush() {
      if (dirty && entries.size) {
        const key = (saved?.key?.algorithm?.name === 'AES-GCM' ? saved.key : undefined) ?? await crypto.subtle.generateKey({name:'AES-GCM',length:256}, false, ['encrypt','decrypt'])
        const iv = crypto.getRandomValues(new Uint8Array(12))
        const ciphertext = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad}, key, new TextEncoder().encode(JSON.stringify([...entries])))
        await transact('readwrite', store => store.put({key, iv, ciphertext}, id))
      } else if (dirty) await transact('readwrite', store => store.delete(id))
      dirty = false
    }
    const sessions = createCheckoutSessionPersistence({
      storage: () => store,
      flush,
      identity: async chain => (await import('../../lib/circleEvmEmailWallet')).circleEvmEmailSessionIdentity(chain),
      refresh: async s => (await import('../../lib/circleEvmEmailWallet')).refreshCircleEvmEmailSession(s),
      resolve: async (s, token, chain) => (await import('../../lib/circleEvmEmailWallet')).restoreBrowserCheckoutWallet(s,token,chain),
    })
    try { return await action(sessions) }
    finally { await flush() }
  })
}

export function savePocketBrowserSession(owner: Owner, session: CircleEvmEmailSession) {
  if (!navigator.locks || !globalThis.indexedDB || !crypto.subtle) return saveCheckoutCircleSession(owner,session)
  return withSession(owner, async sessions => sessions.save(owner,session))
}

// Background work may finish after a different tab has renewed or signed out.
export function updatePocketBrowserSession(owner: Owner, session: CircleEvmEmailSession) {
  if (!navigator.locks || !globalThis.indexedDB || !crypto.subtle) return updateCheckoutCircleSession(owner,session)
  return withSession(owner, async sessions => sessions.saveIfCurrent(owner,session))
}

type RestoreArgs = Parameters<ReturnType<typeof createCheckoutSessionPersistence>['restore']>
export async function restorePocketBrowserSession(...args: RestoreArgs) {
  if (!navigator.locks || !globalThis.indexedDB || !crypto.subtle) return restoreCheckoutCircleSession(...args)
  let migrated = false
  const result = await withSession(args[0], async sessions => {
    const restored = await sessions.restore(...args)
    if (restored || !args[4]()) return restored
    const previous = await restoreCheckoutCircleSession(...args)
    if (previous && args[4]()) {
      sessions.save(args[0], previous)
      migrated = true
      return previous
    }
  })
  if (migrated) clearCheckoutCircleSession(args[0])
  return result
}

export function clearPocketBrowserSession(owner: Owner) {
  clearCheckoutCircleSession(owner)
  if (!navigator.locks || !globalThis.indexedDB) return
  const id = ownerKey(owner)
  return navigator.locks.request(databaseName + id, () => transact('readwrite', store => store.delete(id)))
}
