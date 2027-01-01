import {isAddress,parseUnits,formatUnits,keccak256,toHex} from 'viem'

export type VerifiedPayer = {
  owner:string; fullName:string; birthDate:string; type:'BVN'|'nationalID'; number:string
}
export type Intent = {
  owner:string; reference:string; wallet:string; amountNgn:string; rate:string; route?:import('./naira-circle.js').Route
}
type Refund = {institution:string; accountIdentifier:string; accountName:string}
function requireMatch(ok:unknown):asserts ok {
  if(!ok)throw Error('Naira funding details could not be verified.')
}
function units(value:unknown,places:number) {
  requireMatch(typeof value==='string' && /^\d{1,15}(\.\d{1,18})?$/.test(value))
  requireMatch(!/[1-9]/.test((value.split('.')[1]||'').slice(places)))
  return parseUnits(value,places)
}
function record(value:unknown):Record<string,unknown>{
  requireMatch(value&&typeof value==='object'&&!Array.isArray(value))
  return value as Record<string,unknown>
}
function field(value:unknown){
  requireMatch(typeof value==='string'&&value.trim()&&value.length<=160&&!/[\x00-\x1f]/.test(value))
  return value.trim()
}
function name(value:string){return field(value).normalize('NFKC').toLowerCase().split(/\s+/).sort().join(' ')}

export function matchRefundName(actual:string,expected:string){
 if(!actual?.trim())throw Object.assign(Error('Check your refund account.'),{code:'BANK_ACCOUNT_INVALID'})
 if(name(actual)!==name(expected))throw Object.assign(Error('Use an account in your verified name.'),{code:'BANK_ACCOUNT_MISMATCH'})
}

// The job reference binds server-side provider evidence to Pocket's current
// production KYC. It is never a substitute for a BVN or NIN in the order.
type BankIdentity = {level:'none'|'basic'|'advanced';country?:string;legalName?:string;reference?:string}
export type VerifiedBankEvidence = VerifiedPayer & {verificationReference:string}
export function bindNairaPayer(owner:string,identity:BankIdentity,evidence:VerifiedBankEvidence):VerifiedPayer {
  requireMatch(owner&&owner===evidence.owner&&identity.country==='NG')
  requireMatch(identity.level==='basic'||identity.level==='advanced')
  requireMatch(identity.reference&&identity.reference===evidence.verificationReference)
  requireMatch(identity.legalName&&name(identity.legalName)===name(evidence.fullName))
  requireMatch(['BVN','nationalID'].includes(evidence.type)&&/^\d{11}$/.test(evidence.number))
  return {owner,fullName:identity.legalName,birthDate:evidence.birthDate,type:evidence.type,number:evidence.number}
}

// Trusted inputs only. The backend supplies the linked wallet, identity,
// resolved refund name and rate. Never persist this request object.
export function personalOrder(i:Intent,payer:VerifiedPayer,refund:Refund,now=new Date()) {
  requireMatch(i.owner&&payer.owner===i.owner&&/^pcng-[a-f0-9]{32}$/.test(i.reference))
  requireMatch(isAddress(i.wallet)&&!/^0x0{40}$/i.test(i.wallet))
  requireMatch(units(i.amountNgn,2)*1000000n>=units(i.rate,8)&&units(i.rate,8)>0n)
  requireMatch(['BVN','nationalID'].includes(payer.type)&&/^\d{11}$/.test(payer.number))
  const dob=payer.birthDate
  requireMatch(/^\d{4}-\d{2}-\d{2}$/.test(dob)&&Number.isFinite(Date.parse(dob))&&new Date(dob).toISOString().slice(0,10)===dob)
  const today=now.toISOString().slice(0,10)
  requireMatch(dob<=String(now.getUTCFullYear()-18)+today.slice(4))
  matchRefundName(refund.accountName,payer.fullName)
  requireMatch(/^\d{10}$/.test(refund.accountIdentifier))
  return {amount:i.amountNgn,amountIn:'fiat',rate:i.rate,reference:i.reference,
    source:{type:'fiat',currency:'NGN',refundAccount:{institution:field(refund.institution),accountIdentifier:refund.accountIdentifier,accountName:refund.accountName},
      kyc:{entityType:'person',personDetails:{fullName:payer.fullName,birthDate:dob,idDocument:{type:payer.type,number:payer.number,issuerCountry:'NG'}}}},
    destination:{type:'crypto',currency:'USDC',recipient:{network:'base',address:i.wallet}}}
}

function boundOrder(i:Intent,raw:unknown){
  const o=record(raw),s=record(o.source),d=record(o.destination),r=record(d.recipient)
  requireMatch(o.reference===i.reference&&s.type==='fiat'&&s.currency==='NGN')
  requireMatch(d.type==='crypto'&&d.currency==='USDC'&&r.network==='base'&&field(r.address).toLowerCase()===i.wallet.toLowerCase())
  requireMatch(units(o.rate,8)>0n&&units(o.amount,6)>=1000000n)
  return o
}
export function instructions(i:Intent,raw:unknown,now=Date.now()){
  const o=boundOrder(i,raw),a=record(o.providerAccount)
  requireMatch(units(o.rate,8)===units(i.rate,8))
  requireMatch(['initiated','pending'].includes(String(o.status))&&!o.statusDetail&&a.currency==='NGN')
  const base=units(a.amountToTransfer,2),total=units(a.payerAmount??a.amountToTransfer,2)
  const requested=units(i.amountNgn,2)
  if(base!==requested){
    // Paycrest may include sender and transaction fees in the NGN transfer.
    // Validate the principal and the fee-inclusive total independently, in kobo.
    const rate=units(i.rate,8),principal=units(o.amount,6)
    const fees=units(o.senderFee,6)+units(o.transactionFee,6)
    const scale=10n**12n // six USDC decimals + eight rate decimals - two NGN decimals
    const withinKobo=(n:bigint,kobo:bigint)=>n*rate>=(kobo-1n)*scale&&n*rate<=(kobo+1n)*scale
    requireMatch(base>requested&&fees>0n&&withinKobo(principal,requested)&&withinKobo(principal+fees,base))
  }
  requireMatch(total>=base&&total*100n<=requested*105n)
  const expiresAt=field(a.validUntil),account=field(a.accountIdentifier)
  requireMatch(/^\d{10}$/.test(account)&&Date.parse(expiresAt)>now&&/(Z|[+-]\d\d:\d\d)$/.test(expiresAt))
  return {id:field(o.id),usdc:formatUnits(units(o.amount,6),6),bank:field(a.institution),
    holder:field(a.accountName),account,payerAmount:formatUnits(total,2),expiresAt}
}

const transfer=keccak256(toHex('Transfer(address,address,uint256)'))
const baseUsdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
// Read from the authenticated order API and a trusted Base receipt client.
// This proof only unlocks the existing Add cash review. It never credits cash.
export function verifyDelivery(i:Intent,expected:ReturnType<typeof instructions>,raw:unknown,chain:number,receipt:unknown){
  const o=boundOrder(i,raw),tx=record(receipt)
  requireMatch(o.id===expected.id&&o.status==='settled'&&!o.statusDetail)
  const amount=units(o.amount,6)
  const changed=amount!==units(expected.usdc,6)||units(o.rate,8)!==units(i.rate,8)
  // Paycrest removes payerAmount when re-pricing. Bind the new terms to
  // the original receiving account and never infer proceeds from fiat alone.
  if(changed){
    const a=record(o.providerAccount)
    requireMatch(a.currency==='NGN'&&a.accountIdentifier===expected.account&&a.payerAmount==null)
    requireMatch(units(a.amountToTransfer,2)>0n)
  }
  const hash=field(o.txHash).toLowerCase()
  requireMatch(chain===8453&&/^0x[a-f0-9]{64}$/.test(hash)&&tx.status==='success'&&field(tx.transactionHash).toLowerCase()===hash)
  const recipient='0x'+i.wallet.toLowerCase().slice(2).padStart(64,'0')
  requireMatch(Array.isArray(tx.logs))
  const matches=tx.logs.map(record).filter(l=>!l.removed&&field(l.address).toLowerCase()===baseUsdc&&Array.isArray(l.topics)&&l.topics.length===3&&l.topics[0]===transfer&&l.topics[2]===recipient&&typeof l.data==='string'&&/^0x[a-f0-9]{64}$/i.test(l.data)&&BigInt(l.data)===amount)
  requireMatch(matches.length===1&&Number.isSafeInteger(matches[0].logIndex)&&Number(matches[0].logIndex)>=0)
  return {proof:'8453:'+hash+':'+matches[0].logIndex,amount:formatUnits(amount,6),...(changed?{adjusted:true,rate:field(o.rate)}:{}),state:'ready_for_review' as const}
}

// Only the provider can release an unpaid reservation. Local timer expiry
// hides instructions but never establishes whether money was received.
export function closedWithoutPayment(raw:unknown) {
  const order=record(raw)
  return ['expired','cancelled','failed'].includes(String(order.status))&&
    !order.statusDetail&&!order.txHash&&typeof order.amountPaid==='string'&&
    /^0+(\.0+)?$/.test(order.amountPaid)
}

// The order lookup can truncate the fractional seconds returned at creation.
export function matchingExpiry(saved:ReturnType<typeof instructions>,fresh:ReturnType<typeof instructions>){
  const {expiresAt,...terms}=fresh
  if(Object.entries(terms).some(([k,v])=>saved[k as keyof typeof saved]!==v))return null
  const a=Date.parse(saved.expiresAt),b=Date.parse(expiresAt)
  if(Math.floor(a/1000)!==Math.floor(b/1000))return null
  return new Date(Math.min(a,b)).toISOString()
}
