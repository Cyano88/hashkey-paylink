import {BUSINESS_FEE_BPS,PLATFORM_FEE_BPS} from './platformFees.js'
import {formatUnits,parseUnits} from 'viem'
export type MerchantPaymentFees={businessRevenueVersion?:1;payer:'merchant';rounding?:'provider-4dp';platformFee:string;networkFee:string;netAmount:string}
export function merchantPlatformUnits(gross:bigint,decimals:number,policy:Pick<MerchantPaymentFees,'businessRevenueVersion'|'rounding'>){
 if(policy.businessRevenueVersion!==undefined&&policy.businessRevenueVersion!==1)throw Error('Unknown business fee policy.')
 const bps=BigInt(policy.businessRevenueVersion===1?BUSINESS_FEE_BPS:PLATFORM_FEE_BPS)
 if(policy.rounding===undefined)return gross*bps/10000n
 if(policy.rounding!=='provider-4dp'||decimals!==6)throw Error('Invalid merchant fee precision.')
 return (gross*bps+500000n)/1000000n*100n
}
/** Order amount is the customer's debit. Fee records never change fulfillment value. */
export function validateMerchantPaymentFees(amount:string,fees:MerchantPaymentFees,decimals:number){
 const gross=parseUnits(amount,decimals),platform=parseUnits(fees.platformFee,decimals),network=parseUnits(fees.networkFee,decimals),net=parseUnits(fees.netAmount,decimals)
 const expected=merchantPlatformUnits(gross,decimals,fees)
 if(fees.payer!=='merchant'||gross<=0n||platform!==expected||network<0n||net<=0n||net+platform+network!==gross)throw Error('Merchant payment fees do not match the order.')
 return {gross,platform,network,net,totalFee:platform+network}
}
export function merchantFeeTotal(fees:MerchantPaymentFees,decimals:number){return formatUnits(parseUnits(fees.platformFee,decimals)+parseUnits(fees.networkFee,decimals),decimals)}
