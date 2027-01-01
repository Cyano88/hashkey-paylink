import type {PublicClient} from 'viem'
type Proof={owner:string;link:unknown;wallet:unknown;digest:string;signature:string}
export function checkGatewaySignature(input:Proof,client:PublicClient,chain:'base'|'arc',parallelBankReads?:boolean):Promise<boolean>
export function checkArcSignature(input:Proof,client:PublicClient):Promise<boolean>
