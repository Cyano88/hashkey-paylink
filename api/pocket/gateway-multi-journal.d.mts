import type {queryDurablePostgres} from '../render-durable-store.js'
import type {PublicClient} from 'viem'
// Only the read/recovery surface is exposed to the server.
export function multiJournal(query:typeof queryDurablePostgres):{
  bankUsed(owner:string):Promise<boolean>
  activeSend(owner:string):Promise<string|undefined>
  lookup(owner:string,payment:string):Promise<{state:string}|null>
  drain(client:PublicClient,arc?:PublicClient):Promise<{funded:number;deferred:number;overdue:number}>
}
