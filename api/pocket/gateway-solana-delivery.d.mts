import type {Connection} from '@solana/web3.js'
export const solanaDelivery:Connection|undefined
export function recipientAccount(owner:string,client?:Connection):Promise<string|null>
