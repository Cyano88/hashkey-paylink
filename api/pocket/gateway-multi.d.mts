import type {Hex,PublicClient} from 'viem'
import type {multiJournal} from './gateway-multi-journal.mjs'
import type {readCircleLink} from '../privy-circle-link.js'
export function multiAuthorization(options:{
 pilotOwner:string;secret:Buffer;sendOnly:true;serviceSplit?:boolean;servicePayment?:boolean;sourceDomain?:6|26;readLink:typeof readCircleLink;readWallet:(owner:string,id:string,network?:'base'|'arc')=>Promise<unknown>
 journal:ReturnType<typeof multiJournal>;request:typeof fetch;clients:{base:PublicClient;arc?:PublicClient}
 readPayment:(owner:string,payment:string,read?:typeof readCircleLink)=>Promise<{payer:string;recipient:string;total:string;revision:string;expiresAt:number}>
 authorize:()=>Promise<boolean>
}):{
 prepare(owner:string,payment:string):Promise<{legs:{domain:number;digest:Hex;data:unknown}[];token:string;credit:string;payment:string;maxDebit:string;estimatedFee:string;expiresAt:number}>
 confirm(owner:string,payment:string,token:string,signatures:{domain:6|26;signature:string}[]):Promise<{state:string}>
}

export function gatewaySigning(intent:Record<string,unknown>):{domain:number;message?:string}
export function verifyGatewaySolana(intent:Record<string,unknown>,signature:string):void
