import {formatUnits,parseUnits} from 'viem'
import {POCKET_CELO} from '../src/pocket/lib/pocketCelo.js'

export async function readTextileCheckoutFill(input:{rfqId:string;payer:string;amount:string;openedAt:number;expiresAt:string;claim?:string},request=fetch){
  if(!/^rfq_[a-zA-Z0-9_-]{1,96}$/.test(input.rfqId))throw Error('Invalid payment quote.')
  const headers:Record<string,string>={}
  if(input.claim && /^rfqc_[a-zA-Z0-9_-]{1,256}$/.test(input.claim))headers['X-Rfq-Claim']=input.claim
  else if(process.env.TEXTILE_API_KEY)headers.Authorization='Bearer '+process.env.TEXTILE_API_KEY
  else throw Error('Quote credentials are missing.')
  const response=await request('https://api.textilecredit.com/v2/rfq/'+input.rfqId,{
    headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),
  })
  if(!response.ok)throw Error('Could not confirm the payment quote.')
  const {data}=await response.json()
  const {USDT,cNGN}=POCKET_CELO.assets
  if(data?.status!=='filled')throw Error('The currency conversion has not been confirmed.')
  const created=Date.parse(data.createdAt)
  if(data.rfqId!==input.rfqId||data.chainId!==POCKET_CELO.chainId||
     data.sellToken?.toLowerCase()!==USDT.address.toLowerCase()||data.buyToken?.toLowerCase()!==cNGN.address.toLowerCase()||
     data.taker?.toLowerCase()!==input.payer.toLowerCase()||data.buyAmount!==parseUnits(input.amount,cNGN.decimals).toString()||
     !Number.isFinite(created)||created<input.openedAt||created>Date.parse(input.expiresAt)||
     typeof data.sellAmount!=='string'||!/^[1-9]\d{0,77}$/.test(data.sellAmount)||!/^0x[a-fA-F0-9]{64}$/.test(data.txHash))throw Error('The conversion does not match this checkout.')
  return {rfqId:input.rfqId,swapHash:String(data.txHash).toLowerCase(),debitUsdt:formatUnits(BigInt(data.sellAmount),USDT.decimals)}
}
