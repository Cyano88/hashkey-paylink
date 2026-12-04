import {getAddress, parseUnits, verifyTypedData} from 'viem'
import {POCKET_CELO} from '../src/pocket/lib/pocketCelo.js'

export function merchantCreditApproval(order: {id:string;amount:string;expiresAt:string}, recipient:string, hash:`0x${string}`) {
  return {
    domain:{name:'Hash PayLink Merchant Credit', version:'1', chainId:POCKET_CELO.chainId, verifyingContract:POCKET_CELO.assets.cNGN.address},
    types:{MerchantCredit:[
      {name:'checkoutId',type:'string'}, {name:'merchant',type:'address'}, {name:'amount',type:'uint256'},
      {name:'transferHash',type:'bytes32'}, {name:'orderExpiry',type:'uint256'},
    ]},
    primaryType:'MerchantCredit',
    message:{checkoutId:order.id,merchant:getAddress(recipient),amount:parseUnits(order.amount,POCKET_CELO.assets.cNGN.decimals),transferHash:hash,orderExpiry:BigInt(Math.floor(Date.parse(order.expiresAt)/1000))},
  } as const
}

export async function signedMerchantCredit(order:Parameters<typeof merchantCreditApproval>[0], recipient:string, payer:string, hash:`0x${string}`, signature:unknown) {
  if(typeof signature!=='string'||!/^0x[0-9a-f]{130}$/i.test(signature))return false
  return verifyTypedData({...merchantCreditApproval(order,recipient,hash),address:getAddress(payer),signature:signature as `0x${string}`})
}

export function checkoutFillApproval(order:Parameters<typeof merchantCreditApproval>[0],recipient:string,hash:`0x${string}`,fill:{rfqId:string;swapHash:string;debitUsdt:string}) {
  const credit=merchantCreditApproval(order,recipient,hash)
  return {...credit,primaryType:'CheckoutPayment',types:{CheckoutPayment:[...credit.types.MerchantCredit,
    {name:'quoteId',type:'string'},{name:'conversionHash',type:'bytes32'},{name:'usdtDebit',type:'uint256'},
  ]},message:{...credit.message,quoteId:fill.rfqId,conversionHash:fill.swapHash as `0x${string}`,usdtDebit:parseUnits(fill.debitUsdt,POCKET_CELO.assets.USDT.decimals)}} as const
}