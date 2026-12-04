import {celoDispatchRef} from './checkout-celo-outcome.js'
import {celoCheckoutCalls} from './checkout-celo-gas.js'
import {readReviewedQuote} from './checkout-celo-quote.js'

export async function celoPaymentRequest(order:Parameters<typeof celoCheckoutCalls>[0], payer:{address:string;walletId:string}, rfqId:string){
 const firm=await readReviewedQuote(rfqId)
 const app=process.env.PRIVY_APP_ID||process.env.VITE_PRIVY_APP_ID
 if(!firm||firm.review.rfqId!==rfqId||!app||!process.env.PRIVY_APP_SECRET||!/^[a-z0-9_-]{1,128}$/i.test(payer.walletId))throw Error('Payment approval is unavailable.')
 const calls=celoCheckoutCalls(order,payer.address,firm,Date.now())
 return {version:1 as const,method:'POST' as const,url:'https://api.privy.io/v1/wallets/'+payer.walletId+'/rpc',
  headers:{'privy-app-id':app,'privy-idempotency-key':order.id+'-'+rfqId,'privy-request-expiry':String(Date.parse(firm.review.expiresAt))},
  body:{chain_type:'ethereum',method:'wallet_sendCalls',caip2:'eip155:42220',params:{calls}}}
}

export async function submitCeloPayment(request:Awaited<ReturnType<typeof celoPaymentRequest>>,signature:string){
 const auth=Buffer.from(request.headers['privy-app-id']+':'+process.env.PRIVY_APP_SECRET).toString('base64')
 const response=await fetch(request.url,{method:'POST',headers:{...request.headers,Authorization:'Basic '+auth,'content-type':'application/json','privy-authorization-signature':signature},
  body:JSON.stringify(request.body),redirect:'error',signal:AbortSignal.timeout(30000)})
 const body=await response.json()
 if(response.status===400&&body?.code==='invalid_data'&&!body.data?.transaction_id&&!body.data?.hash&&!body.data?.user_operation_hash)return 'rejected'
 return response.ok?celoDispatchRef(new URL(request.url).pathname.split('/')[3],body.data):undefined
}
