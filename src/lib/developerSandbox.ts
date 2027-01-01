import {CHECKOUT_ACCEPTANCE} from './checkoutAcceptance.js'
export const SANDBOX_ASSETS: Record<string, readonly string[]> = {base:CHECKOUT_ACCEPTANCE.base,arc:CHECKOUT_ACCEPTANCE.arc,solana:CHECKOUT_ACCEPTANCE.solana}
export function supportedSandboxPayment({network,asset}:Pick<SandboxPayment,'network'|'asset'>){
 return typeof network==='string'&&Object.prototype.hasOwnProperty.call(SANDBOX_ASSETS,network)&&SANDBOX_ASSETS[network].includes(asset)
}
export const SANDBOX_ENDPOINT = '/api/developer-projects?resource=sandbox'
export type SandboxBusiness={payout?:'reserved'|'settled'|'failed';channel:'xpay'|'link'|'api'|'marketplace';commissionBps:number;stage:'unfunded'|'pending'|'available';fee:string;total:string;balances:Array<{role:'merchant'|'commission';pending:string;available:string;reserved?:string;paid?:string}>}
export type SandboxPayment = {business?:SandboxBusiness;id:string; title:string; amount:string; network:string; asset:string; status:'pending'|'processing'|'paid'|'failed'|'expired'; createdAt:string; updatedAt:string; environment:'test'; simulated:true; reference:string}
export type SandboxSnapshot = {payments:SandboxPayment[]; keys:Array<{id:string;prefix:string;createdAt:string;revokedAt?:string}>}
