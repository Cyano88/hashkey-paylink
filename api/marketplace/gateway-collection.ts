import {getAddress, padHex, parseAbi, parseEventLogs, zeroAddress, type TransactionReceipt} from 'viem'
import {BASE_STABLECOINS} from '../../src/lib/baseStablecoins.js'
import type {MarketplaceCollectionSession} from './collections.js'

// Supplied only by the server's checkout authorization journal. Never infer a
// purchase from a transfer to the shared holding account, or from client logs.
export type GatewayCollectionPlan = {
  checkoutId:string; projectId:string; paymentId:string; quoteId:string
  refundWallet:string; transactionHash:string
  legs:Array<{recipient:string; units:string; domain:6|26; hash:string}>
}
const minter='0x2222222d7164433c4c09b0b0d809a9b52c04c205'
const abi=parseAbi([
  'event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)',
  'event Transfer(address indexed from,address indexed to,uint256 value)'
])
const token=getAddress(BASE_STABLECOINS.USDC.address)
function requireMatch(value:unknown):asserts value {
  if(!value)throw Error('Gateway collection does not match the authorized checkout.')
}

// Initial scope: one Base transaction, one mint per recipient, one EVM payer.
// Reject partial batches, delegated signers and unrelated transfers. The parent
// verifier independently enforces block finality, checkout expiry and replay.
export function verifyGatewayCollection(plan:GatewayCollectionPlan, session:Pick<MarketplaceCollectionSession,
  'payerWallet'|'payerFees'|'sessionId'|'paymentId'|'projectId'|'transactionHash'|'holdingAddress'|'amountUnits'>,
  receipt:TransactionReceipt, fees:ReadonlyArray<{recipient:string;units:bigint}>) {
  const payer=getAddress(session.payerWallet)
  requireMatch(session.payerFees && plan.quoteId===session.payerFees.quoteId &&
    plan.checkoutId===session.sessionId && plan.paymentId===session.paymentId &&
    plan.projectId===session.projectId && getAddress(plan.refundWallet)===payer &&
    payer!==zeroAddress && plan.transactionHash===session.transactionHash &&
    receipt.transactionHash.toLowerCase()===plan.transactionHash && receipt.status==='success')
  const expected=[{recipient:session.holdingAddress,units:BigInt(session.amountUnits)},...fees]
  const source=padHex(payer.toLowerCase() as `0x${string}`)
  const used=parseEventLogs({abi,eventName:'AttestationUsed',logs:receipt.logs}).filter(l=>l.address.toLowerCase()===minter)
  const transfers=parseEventLogs({abi,eventName:'Transfer',logs:receipt.logs}).filter(l=>getAddress(l.address)===token)
  const events=[...used,...transfers]
  requireMatch(expected.length===plan.legs.length && expected.length===used.length && expected.length===transfers.length &&
    new Set(expected.map(e=>getAddress(e.recipient))).size===expected.length &&
    new Set(plan.legs.map(l=>l.hash)).size===expected.length &&
    new Set(events.map(l=>l.logIndex)).size===events.length)
  for(const e of events)requireMatch(!e.removed && e.logIndex!==null && Number.isSafeInteger(e.logIndex) && e.logIndex>=0 &&
    e.blockNumber===receipt.blockNumber && e.transactionHash===receipt.transactionHash && e.blockHash===receipt.blockHash)
  for(const {recipient,units} of expected){
    const to=getAddress(recipient)
    const leg=plan.legs.find(l=>getAddress(l.recipient)===to)
    requireMatch(leg && [6,26].includes(leg.domain) && leg.units===units.toString() && units>0n &&
      /^0x[a-f0-9]{64}$/.test(leg.hash) && leg.hash!=='0x'+'0'.repeat(64))
    requireMatch(used.some(({args:a})=>a.transferSpecHash===leg.hash && a.sourceDomain===leg.domain &&
      a.sourceDepositor===source && a.sourceSigner===source && getAddress(a.token)===token &&
      getAddress(a.recipient)===to && a.value===units))
    requireMatch(transfers.some(({args:a})=>a.from===zeroAddress && getAddress(a.to)===to && a.value===units))
  }
}
