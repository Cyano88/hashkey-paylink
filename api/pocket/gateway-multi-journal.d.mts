import type {queryDurablePostgres} from '../render-durable-store.js'
import type {PublicClient} from 'viem'
export function earlyServiceReceipt(owner:string,payment:string):boolean
// Only the read/recovery surface is exposed to the server.
export function multiJournal(query:typeof queryDurablePostgres,notify?:(owner:string,id:string)=>void):{
  withArcGiftSource<T>(owner:string,address:string,run:()=>Promise<T>):Promise<T>
  start(options:{owner:string;payment:string;sources:{domain:number;depositor:string}[];review:()=>Promise<{total:string;expiresAt:number;proofs:unknown[]}>;submit:()=>Promise<void>}):Promise<{state:string}>
  bankUsed(owner:string):Promise<boolean>
  activeSend(owner:string):Promise<string|undefined>
  lookup(owner:string,payment:string):Promise<{state:string;transactions?:string[];receipt?:{ownWallet?:boolean};fast?:boolean;retryMs?:number;dispatchedAt?:number}|null>
  drain(client:PublicClient,arc?:PublicClient,solana?:import('@solana/web3.js').Connection,target?:{owner:string;payment:string}):Promise<{funded:number;deferred:number;overdue:number;retryMs?:number}>
}
