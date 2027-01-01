import {parseUnits} from 'viem'
import {EVM_PLATFORM_TREASURY, PLATFORM_FEE_BPS} from '../../src/lib/platformFees.js'
/** Explicit fee for checkout flows. Personal bank transfers use the provider profile. */
// The customer pays the network cost on top of our full platform fee.
// Pin this per order; Paycrest's profile default deducts costs from our fee.
export function xpaySenderFee(){return {senderFeePercent:String(PLATFORM_FEE_BPS/100),senderFeeAddress:EVM_PLATFORM_TREASURY,transactionFeePayer:'customer' as const}}
export function assertXPaySenderFee(data:unknown){
 const d=data as Record<string,unknown>|undefined
 const fail=()=>{throw Object.assign(new Error('The bank fee could not be verified. Please try again.'),{status:503})}
 if(!d||!/^\d+(?:\.\d+)?$/.test(String(d.senderFeePercent))||Number(d.senderFeePercent)!==PLATFORM_FEE_BPS/100)fail()
 const decimal=(v:unknown)=>typeof v==='string'&&/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(v)
 if(!decimal(d!.amount)||!decimal(d!.senderFee))fail()
 const expected=parseUnits(d!.amount as string,18)*BigInt(PLATFORM_FEE_BPS)/10000n
 const fee=parseUnits(d!.senderFee as string,18)
 // Paycrest also returns senderFee rounded to four decimal places, even
 // when amount has six. Accept that exact rounded value, not a broad tolerance.
 const providerStep=10n**14n
 const providerRounded=(expected+providerStep/2n)/providerStep*providerStep
 const precise=fee>=expected-10n**12n&&fee<=expected+10n**12n
 if(!precise&&fee!==providerRounded)fail()
 if(d!.senderFeeAddress&&String(d!.senderFeeAddress).toLowerCase()!==EVM_PLATFORM_TREASURY.toLowerCase())fail()
}

export function assertPocketProfileFee(data: unknown, token: 'USDC' | 'USDT') {
  const order = data as Record<string, unknown> | null
  const fail = (): never => { throw Object.assign(Error('The bank fee could not be verified. Please try again.'), {status:503}) }
  const units = (value: unknown) => {
    if (typeof value !== 'string' || !/^\d{1,20}(?:\.\d{1,18})?$/.test(value)) return fail()
    return parseUnits(value,18)
  }
  const account = (order?.providerAccount ?? order?.provider_account) as Record<string, unknown> | undefined
  const amount = units(order?.amount)
  const fee = units(order?.senderFee)
  const network = units(order?.transactionFee)
  const total = units(account?.amountToTransfer ?? account?.amount_to_transfer)
  const percent = units(order?.senderFeePercent)
  // Never add a top-up if the configured profile gives a lower rate.
  if (percent > parseUnits('0.5',18) || amount <= 0n || total <= 0n || account?.currency !== token) fail()
  const calculated = amount * percent / parseUnits('100',18)
  const capped = calculated > parseUnits('50',18) ? parseUnits('50',18) : calculated
  const step = 10n ** 14n
  const rounded = (capped + step / 2n) / step * step
  const micro = 10n ** 12n
  if (fee !== rounded && (fee < capped - micro || fee > capped + micro)) fail()
  if (order?.senderFeeAddress && String(order.senderFeeAddress).toLowerCase() !== EVM_PLATFORM_TREASURY.toLowerCase()) fail()
  const difference = total - amount - fee - network
  if (total % micro !== 0n || difference < -micro || difference > micro) fail()
}
