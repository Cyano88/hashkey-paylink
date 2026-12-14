import { createHash } from 'node:crypto'

type Request = { reference:string; amount:string; token:string; currency:string; refundAddress:string; bankCode:string; accountNumber:string }
const zero = (v:unknown) => (typeof v === 'number' || typeof v === 'string') && /^0(?:\.0+)?$/.test(String(v))
const hold = () => Object.assign(Error('We couldn?t verify the previous transfer. Check Activity before trying again.'),{status:409})

export async function renewExpiredBankReference<T>(input: Request, lookup:(ref:string)=>Promise<any>, create:(ref:string)=>Promise<T>) {
  const order = await lookup(input.reference).catch(()=>null)
  const recipient = order?.destination?.recipient
  const logs = order?.transactionLogs
  const oldFiat = Number(order?.amount) * Number(order?.rate)
  if (!order?.id || order.reference !== input.reference || order.status !== 'expired' ||
      !(Date.parse(order.providerAccount?.validUntil) <= Date.now()) ||
      !zero(order.amountPaid) || !zero(order.percentSettled) || !zero(order.amountReturned) ||
      !Array.isArray(logs) || !logs.every(log=>log?.status==='order_initiated' && !log.tx_hash && !log.txHash && !log.transactionHash) ||
      order.source?.type !== 'crypto' || order.source.currency !== input.token || order.source.network !== 'base' ||
      order.source.refundAddress?.toLowerCase() !== input.refundAddress.toLowerCase() ||
      order.destination?.type !== 'fiat' || order.destination.currency !== input.currency ||
      recipient?.institution !== input.bankCode || recipient.accountIdentifier !== input.accountNumber ||
      !(Math.abs(oldFiat - Number(input.amount)) <= Math.max(0.01,Number(order.rate)/1e6))) throw hold()

  // Concurrent retries must target the same replacement. Never rotate on a timeout.
  const suffix = createHash('sha256').update(input.reference+'|'+order.id).digest('hex').slice(0,20)
  return create(input.reference.slice(0,69)+'-'+suffix)
}
