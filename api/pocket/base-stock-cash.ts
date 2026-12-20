import {stockStatus} from './base-stock-registry.js'
import {inspectStockReview} from './base-stock-review.js'
import {generateJwt} from '@coinbase/cdp-sdk/auth'
import {createPublicClient,http,keccak256,isAddress,zeroAddress,parseAbi,type Address} from 'viem'
import {base as baseChain} from 'viem/chains'
import {requireCircleGasStationEvmWallet} from '../circle-evm-gas-station.js'
import {linkedSources} from './gateway-unified.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
import {baseStocks} from './base-stock-assets.js'
type Order={symbol:string;side:'buy'|'sell';inputUnits:string}
async function getSigner(address:Address){
  const client=createPublicClient({chain:baseChain,transport:http(process.env.PRIVATE_RPC_URL||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
  if(await client.getChainId()!==8453)throw Error('Wrong stock network')
  return client.readContract({address,abi:parseAbi(['function getNativeOwner() view returns (address)']),functionName:'getNativeOwner'})
}
async function readSalePosition(wallet:Address,token:Address){
  const client=createPublicClient({chain:baseChain,transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
  if(await client.getChainId()!==baseChain.id)throw Error('Wrong stock network')
  const abi=parseAbi(['function balanceOf(address) view returns (uint256)','function uiMultiplier() view returns (uint256)'])
  const [balance,multiplier]=await client.multicall({allowFailure:false,contracts:[
    {address:token,abi,functionName:'balanceOf',args:[wallet]},
    {address:token,abi,functionName:'uiMultiplier'}
  ]})
  return {balance,multiplier}
}
const shareUnits=(raw:bigint,multiplier:bigint)=>raw*multiplier/10n**18n

async function readWallet(token:string,id:string){
  const {readCircleUserWallet}=await import('../circle-solana-email.js')
  return readCircleUserWallet(token,'base',id)
}
type PriceRequest={taker:string;signerAddress:string;fromToken:string;toToken:string;fromAmount:string}
type Dependencies={
  status?:typeof stockStatus
  eligible:(owner:string,symbol:Order['symbol'],side:Order['side'])=>Promise<boolean>
  onWallet?:(id:string)=>void
  readWallet?:typeof readWallet
  signer?:typeof getSigner
  salePosition?:typeof readSalePosition
  read?:Parameters<typeof linkedSources>[1]
  gateway?:typeof fetch
  price?:(input:PriceRequest)=>Promise<unknown>
}

// Reserve one basis point for provider rounding. The output check still enforces the full 99% floor.
const requestedSlippageBps=99
async function coinbasePrice(input:PriceRequest,review=false):Promise<unknown>{
  const apiKeyId=process.env.POCKET_STOCKS_CDP_KEY_ID?.trim()
  const apiKeySecret=process.env.POCKET_STOCKS_CDP_KEY_SECRET?.trim()
  if(!apiKeyId||!apiKeySecret)throw Error('Stock pricing unavailable')
  const requestHost='api.cdp.coinbase.com',requestPath=review?'/platform/v2/evm/swaps':'/platform/v2/evm/swaps/quote'
  const method=review?'POST':'GET'
  const jwt=await generateJwt({apiKeyId,apiKeySecret,requestMethod:method,requestHost,requestPath,expiresIn:60})
  const query=new URLSearchParams({...input,network:'base',slippageBps:String(requestedSlippageBps)})
  const response=await fetch('https://'+requestHost+requestPath+(review?'':'?'+query),{
    method,body:review?JSON.stringify({...input,network:'base',slippageBps:requestedSlippageBps}):undefined,
    headers:{...(review?{'Content-Type':'application/json'}:{}),Authorization:'Bearer '+jwt},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6500)
  })
  if(!response.ok)throw Error('Stock pricing unavailable')
  return response.json()
}

function positive(value:unknown):value is string{
  return typeof value==='string'&&/^[1-9]\d{0,35}$/.test(value)
}
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)
}

function quotedUsdcFee(quote:unknown,platform:bigint){
  if(!record(quote)||!record(quote.fees))return null
  let total=platform
  for(const fee of [quote.fees.protocolFee,quote.fees.gasFee]){
    if(fee===null)continue
    if(!record(fee)||typeof fee.amount!=='string'||!/^(0|[1-9]\d{0,35})$/.test(fee.amount))return null
    if(fee.amount==='0')continue
    if(typeof fee.token!=='string'||fee.token.toLowerCase()!==usdc)return null
    total+=BigInt(fee.amount)
  }
  return String(total)
}
function validatePrice(quote:unknown,request:PriceRequest): asserts quote is {
  toAmount:string;minToAmount:string;issues:{balance:unknown;allowance:unknown;simulationIncomplete:boolean}
}{
  if(!record(quote)||quote.liquidityAvailable!==true||
     typeof quote.fromToken!=='string'||quote.fromToken.toLowerCase()!==request.fromToken||
     typeof quote.toToken!=='string'||quote.toToken.toLowerCase()!==request.toToken||
     quote.fromAmount!==request.fromAmount||!positive(quote.toAmount)||!positive(quote.minToAmount)||
     BigInt(quote.minToAmount)>BigInt(quote.toAmount)||
     BigInt(quote.minToAmount)*100n<BigInt(quote.toAmount)*99n||
     !record(quote.issues)||typeof quote.issues.simulationIncomplete!=='boolean'||
     !('balance' in quote.issues)||!('allowance' in quote.issues))throw Error('Invalid stock price')
}

// A smaller sale is a new decision. Only probe the indicative GET endpoint.
async function smallerSale(order:Order,request:PriceRequest,multiplier:bigint,price:NonNullable<Dependencies['price']>){
  const unavailable={state:'no-liquidity'} as const
  const smaller=BigInt(request.fromAmount)/10n
  const suggestedShares=shareUnits(smaller,multiplier)
  if(suggestedShares===0n)return unavailable
  const candidate={...request,fromAmount:String(smaller)}
  try{
    const quote=await price({...candidate})
    validatePrice(quote,candidate)
    if(quote.issues.balance!==null||quote.issues.simulationIncomplete)return unavailable
    return {state:'smaller-sale-available',symbol:order.symbol,side:'sell',
      requestedInputUnits:order.inputUnits,suggestedInputUnits:candidate.fromAmount,
      suggestedShareUnits:String(suggestedShares),stockDecimals:8,
      requiresNewReview:true,executable:false} as const
  }catch{return unavailable}
}

// Internal indicative pricing only. No executable quotes, approvals or signed funding intents.
export async function previewBaseStock(owner:string,order:Order,userToken:string,deps:Dependencies){
  return priceStock(owner,order,userToken,deps,deps.price??coinbasePrice)
}

async function priceStock(owner:string,order:Order,userToken:string,deps:Dependencies,suggestionPrice:NonNullable<Dependencies['price']>){
  const {symbol,side,inputUnits}=order
  if(!owner||typeof symbol!=='string'||symbol!=='NVDAc'||!Object.hasOwn(baseStocks,symbol)||
    side!=='sell'||!positive(inputUnits)||inputUnits.length>18)throw Error('Invalid stock request')
  if(await deps.eligible(owner,symbol,side)!==true)return {state:'ineligible'} as const
  const stock=baseStocks[symbol]
  if(!isAddress(stock.address))throw Error('Invalid stock address')
  const status=await (deps.status??stockStatus)(symbol,stock)
  if(status!=='active')return {state:status==='paused'?'stock-paused':'stock-unavailable'} as const
  const {base}=await linkedSources(owner,deps.read)
  if(!base)return {state:'base-wallet-required'} as const
  if(!userToken||userToken.length>8000)throw Error('Unlock Pocket to continue')
  const owned=await (deps.readWallet??readWallet)(userToken,base.id)
  if(owned?.state!=='LIVE')return {state:'base-wallet-required'} as const
  const wallet=requireCircleGasStationEvmWallet({chain:'base',walletId:base.id,walletAddress:base.depositor,wallets:[owned]})
  deps.onWallet?.(base.id)
  const signerAddress=await (deps.signer??getSigner)(wallet.address)
  if(!isAddress(signerAddress)||signerAddress===zeroAddress||signerAddress.toLowerCase()===base.depositor)
    throw Error('Could not verify stock signer')
  const amount=BigInt(inputUnits)
  const position=await (deps.salePosition??readSalePosition)(wallet.address,stock.address)
  if(position&&position.balance<amount)return {state:'insufficient-stock'} as const
  const shares=position?shareUnits(amount,position.multiplier):null
  if((shares===null||shares<=0n))return {state:'stock-unavailable'} as const
  const fee=0n
  const request={taker:base.depositor,signerAddress,fromToken:stock.address,toToken:usdc,
    fromAmount:String(amount-fee)}
  const quote=await (deps.price??coinbasePrice)({...request})
  if(record(quote)&&quote.liquidityAvailable===false){
    if(position)return smallerSale({symbol,side,inputUnits},request,position.multiplier,suggestionPrice)
    return {state:'no-liquidity'} as const
  }
  validatePrice(quote,request)
  if(quote.issues.balance!==null)return {state:'insufficient-stock'} as const
  const quotedFeeUsdcUnits=quotedUsdcFee(quote,fee)

  const funding=null
  return {
    state:'preview',executable:false,chainId:8453,walletProvider:'circle',symbol,side,inputUnits,
    stockDecimals:stock.decimals,saleShareUnits:shares?.toString()??null,platformFeeUsdcUnits:String(fee),quotedFeeUsdcUnits,swapInputUnits:request.fromAmount,
    expectedOutputUnits:quote.toAmount,minimumOutputUnits:quote.minToAmount,
    needsAllowance:quote.issues.allowance!==null,needsFunding:false,
    simulationIncomplete:quote.issues.simulationIncomplete,
    funding,output:'base-usdc',cashCreditUnits:null,finalCostKnown:false
  } as const
}

export async function reviewBaseStock(owner:string,order:Order,userToken:string,deps:Omit<Dependencies,'price'>&{
    review?:NonNullable<Dependencies['price']>
    indicative?:NonNullable<Dependencies['price']>
    // Internal retention only. The HTTP preview never receives the unsigned transaction.
    retain?:(quote:unknown,request:PriceRequest&{permitHash:string;calldataHash:string;minimumOutputUnits:string;expectedOutputUnits:string})=>void
    readState?:Parameters<typeof inspectStockReview>[2]
  }){
  let envelope:{quote:unknown;request:PriceRequest}|undefined
  let checked:Awaited<ReturnType<typeof inspectStockReview>>|undefined
  const result=await priceStock(owner,order,userToken,{...deps,price:async input=>{
    const quote=deps.review?await deps.review({...input}):await coinbasePrice(input,true)
    if(record(quote)&&quote.liquidityAvailable===true){
      envelope={quote:structuredClone(quote),request:{...input}}
      checked=await inspectStockReview(envelope.quote,input,deps.readState)
      return envelope.quote
    }
    return quote
  }},deps.indicative??coinbasePrice)
  if(result.state!=='preview')return result
  if(!checked||checked.approvalUnits!==result.swapInputUnits||result.quotedFeeUsdcUnits===null)
    throw Error('Incomplete Base stock review')
  if(order.side==='sell'&&checked.needsFunding)return {state:'insufficient-stock'} as const
  if(BigInt(checked.permitDeadlineSeconds)<=BigInt(Math.floor(Date.now()/1000)))return {state:'expired'} as const
  if(envelope&&deps.retain){
    const q=envelope.quote
    if(!record(q)||!record(q.permit2)||typeof q.permit2.hash!=='string'||!record(q.transaction)||
       typeof q.transaction.data!=='string')throw Error('Incomplete Base stock review')
    deps.retain(q,{...envelope.request,permitHash:q.permit2.hash,calldataHash:keccak256(q.transaction.data as `0x${string}`),
      minimumOutputUnits:result.minimumOutputUnits,expectedOutputUnits:result.expectedOutputUnits})
  }
  return {...result,...checked,reviewedEnvelope:true,signatureVerified:false,
    needsFunding:false,fundingSource:'base-stock'} as const
}
