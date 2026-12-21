import {stockStatus} from './base-stock-registry.js'
import {purchaseBatch,purchaseFee,saleBatch,salePrice} from './base-stock-direct-sale.js'
import {generateJwt} from '@coinbase/cdp-sdk/auth'
import {createPublicClient,http,keccak256,isAddress,zeroAddress,parseAbi,type Address} from 'viem'
import {base as baseChain} from 'viem/chains'
import {requireCircleGasStationEvmWallet} from '../circle-evm-gas-station.js'
import {readCircleLink,circleLinkKey} from '../privy-circle-link.js'

const usdc='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
import {baseStocks} from './base-stock-assets.js'
type Order={symbol:string;side:'buy'|'sell';inputUnits:string}
async function getSigner(address:Address){
  const client=createPublicClient({chain:baseChain,transport:http(process.env.PRIVATE_RPC_URL||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
  if(await client.getChainId()!==8453)throw Error('Wrong stock network')
  return client.readContract({address,abi:parseAbi(['function getNativeOwner() view returns (address)']),functionName:'getNativeOwner'})
}
async function readSalePosition(wallet:Address,token:Address,buy=false){
  const client=createPublicClient({chain:baseChain,transport:http(process.env.PRIVATE_RPC_URL?.trim()||'https://mainnet.base.org',{timeout:5000,retryCount:0})})
  if(await client.getChainId()!==baseChain.id)throw Error('Wrong stock network')
  const abi=parseAbi(['function balanceOf(address) view returns (uint256)','function uiMultiplier() view returns (uint256)'])
  const [balance,multiplier]=await client.multicall({allowFailure:false,contracts:[
    {address:buy?usdc:token,abi,functionName:'balanceOf',args:[wallet]},
    {address:token,abi,functionName:'uiMultiplier'}
  ]})
  return {balance,multiplier}
}
const shareUnits=(raw:bigint,multiplier:bigint)=>raw*multiplier/10n**18n

async function readWallet(token:string,id:string){
  const {readCircleUserWallet}=await import('../circle-solana-email.js')
  return readCircleUserWallet(token,'base',id)
}
async function stockWallet(owner:string,userToken:string,deps:Dependencies){
  const link=await (deps.read??readCircleLink)(circleLinkKey(owner,'base','payment'))
  if(link&&(link.privyUserId!==owner||link.chain!=='base'||link.purpose!=='payment'||link.circleBlockchain!=='BASE'||
    !link.circleWalletId||!isAddress(link.circleWalletAddress)||link.circleWalletAddress===zeroAddress))throw Error('Invalid stock wallet')
  const base=link?{id:link.circleWalletId,depositor:link.circleWalletAddress.toLowerCase()}:null
  if(!base)return {state:'base-wallet-required'} as const
  if(!userToken||userToken.length>8000)throw Error('Unlock Pocket to continue')
  const owned=await (deps.readWallet??readWallet)(userToken,base.id)
  if(owned?.state!=='LIVE')return {state:'base-wallet-required'} as const
  const wallet=requireCircleGasStationEvmWallet({chain:'base',walletId:base.id,walletAddress:base.depositor,wallets:[owned]})
  deps.onWallet?.(base.id)
  const signerAddress=await (deps.signer??getSigner)(wallet.address)
  if(!isAddress(signerAddress)||signerAddress===zeroAddress||signerAddress.toLowerCase()===base.depositor)
    throw Error('Could not verify stock signer')
  return {wallet,base,signerAddress,state:null} as const
}
type PriceRequest={taker:string;signerAddress:string;fromToken:string;toToken:string;fromAmount:string}
type Dependencies={
  status?:typeof stockStatus
  eligible:(owner:string,symbol:Order['symbol'],side:Order['side'])=>Promise<boolean>
  onWallet?:(id:string)=>void
  readWallet?:typeof readWallet
  signer?:typeof getSigner
  salePosition?:typeof readSalePosition
  read?:typeof readCircleLink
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
  if(!owner||typeof symbol!=='string'||!Object.hasOwn(baseStocks,symbol)||
    side!=='sell'||!positive(inputUnits)||inputUnits.length>18)throw Error('Invalid stock request')
  if(await deps.eligible(owner,symbol,side)!==true)return {state:'ineligible'} as const
  const stock=baseStocks[symbol]
  if(!isAddress(stock.address))throw Error('Invalid stock address')
  const status=await (deps.status??stockStatus)(symbol,stock)
  if(status!=='active')return {state:status==='paused'?'stock-paused':'stock-unavailable'} as const
  const identity=await stockWallet(owner,userToken,deps)
  if(identity.state)return identity
  const {wallet,base,signerAddress}=identity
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
  const quotedFeeUsdcUnits='0'

  const funding=null
  return {
    state:'preview',executable:false,chainId:8453,walletProvider:'circle',symbol,side,inputUnits,
    stockDecimals:stock.decimals,tradeMultiplier:String(position!.multiplier),saleShareUnits:shares?.toString()??null,platformFeeUsdcUnits:String(fee),quotedFeeUsdcUnits,swapInputUnits:request.fromAmount,
    expectedOutputUnits:quote.toAmount,minimumOutputUnits:quote.minToAmount,
    needsAllowance:quote.issues.allowance!==null,needsFunding:false,
    simulationIncomplete:quote.issues.simulationIncomplete,
    funding,output:'base-usdc',cashCreditUnits:null,finalCostKnown:false
  } as const
}

export async function reviewBaseStock(owner:string,order:Order,userToken:string,deps:Dependencies&{
    retain?:(quote:unknown,request:PriceRequest&{permitHash:string;calldataHash:string;minimumOutputUnits:string;expectedOutputUnits:string})=>void
  }){
  if(order.side==='buy'){
    const {symbol,side,inputUnits}=order
    if(!owner||typeof symbol!=='string'||!Object.hasOwn(baseStocks,symbol)||
      side!=='buy'||!positive(inputUnits)||inputUnits.length>18)throw Error('Invalid stock request')
    if(await deps.eligible(owner,symbol,side)!==true)return {state:'ineligible'} as const
    const stock=baseStocks[symbol]
    if(!isAddress(stock.address))throw Error('Invalid stock address')
    const status=await (deps.status??stockStatus)(symbol,stock)
    if(status!=='active')return {state:status==='paused'?'stock-paused':'stock-unavailable'} as const
    const identity=await stockWallet(owner,userToken,deps)
    if(identity.state)return identity
    const {wallet,base,signerAddress}=identity
    const amount=BigInt(inputUnits)

    const {balance,multiplier}=await (deps.salePosition??readSalePosition)(wallet.address,stock.address,true)
    if(balance<amount)return {state:'insufficient-usdc',shortfallUnits:String(amount-balance)} as const
    const fee=purchaseFee(amount),net=amount-fee
    const request={taker:base.depositor,signerAddress,fromToken:usdc,toToken:stock.address,fromAmount:String(net)}
    const [route,benchmark]=await Promise.all([salePrice(net,true,symbol),(deps.price??coinbasePrice)({...request})])
    if(!route||record(benchmark)&&benchmark.liquidityAvailable===false)return {state:'no-liquidity'} as const
    validatePrice(benchmark,request)
    if(benchmark.issues.balance!==null||route.out<BigInt(benchmark.minToAmount))return {state:'no-liquidity'} as const
    const {out,tick,venue}=route
    const floor=(out*99n+99n)/100n
    const minimum=floor>BigInt(benchmark.minToAmount)?floor:BigInt(benchmark.minToAmount)
    if(shareUnits(minimum,multiplier)<=0n)return {state:'no-liquidity'} as const
    const deadline=Math.floor(Date.now()/1000)+60
    const callData=purchaseBatch(wallet.address,amount,minimum,deadline,symbol,tick,venue)
    const {estimateCircleOwnedEvmBatch}=await import('../circle-solana-email.js')
    const gas=await estimateCircleOwnedEvmBatch({chain:'base',userToken,walletId:base.id,walletAddress:wallet.address,callData})
    if(!Number.isFinite(Number(gas))||Number(gas)<=0||deadline*1000<=Date.now()+5000)throw Error('Buy estimate unavailable')
    deps.retain?.({route:'base-direct-buy-v2',deadline,tick,venue,multiplier:String(multiplier)},{taker:base.depositor,signerAddress,fromToken:usdc,toToken:stock.address,
      fromAmount:String(net),permitHash:'',calldataHash:keccak256(callData),minimumOutputUnits:String(minimum),expectedOutputUnits:String(out)})
    return {state:'preview',side,symbol,inputUnits,approvalUnits:String(net),swapInputUnits:String(net),executable:false,
      reviewedEnvelope:true,signatureVerified:false,simulationIncomplete:false,platformFeeUsdcUnits:String(fee),
      quotedFeeUsdcUnits:String(fee),saleShareUnits:null,expectedOutputUnits:String(shareUnits(out,multiplier)),
      minimumOutputUnits:String(shareUnits(minimum,multiplier)),permitDeadlineSeconds:String(deadline),output:'stock',maxDebitUnits:inputUnits} as const
  }
  let walletId=""
  let request:PriceRequest|undefined
  const result=await priceStock(owner,order,userToken,{...deps,onWallet:id=>{walletId=id;deps.onWallet?.(id)},price:async input=>{
    request={...input}
    return (deps.price??coinbasePrice)(input)
  }},deps.price??coinbasePrice)
  if(result.state!=='preview')return result
  if(!request||!isAddress(request.taker))throw Error('Missing sale wallet')
  // Only use the provider price as a benchmark. Never execute provider-supplied calldata.
  const amount=BigInt(order.inputUnits)
  const route=await salePrice(amount,false,order.symbol)
  if(!route)return {state:'no-liquidity'} as const
  const {out,tick,venue}=route
  const floor=(out*99n+99n)/100n
  const reference=BigInt(result.minimumOutputUnits)
  const minimum=floor>reference?floor:reference
  if(out<minimum||minimum===0n)return {state:'no-liquidity'} as const
  const deadline=Math.floor(Date.now()/1000)+60
  const callData=saleBatch(request.taker,amount,minimum,deadline,order.symbol,tick,venue)
  const {estimateCircleOwnedEvmBatch}=await import('../circle-solana-email.js')
  const gas=await estimateCircleOwnedEvmBatch({chain:'base',userToken,walletId,walletAddress:request.taker,callData})
  if(!Number.isFinite(Number(gas))||Number(gas)<=0||deadline*1000<=Date.now()+5000)throw Error('Sale estimate unavailable')
  const calldataHash=keccak256(callData)
  deps.retain?.({route:'base-direct-sell-v2',deadline,tick,venue,multiplier:result.tradeMultiplier},{...request,permitHash:'',calldataHash,
    minimumOutputUnits:String(minimum),expectedOutputUnits:String(out)})
  return {...result,expectedOutputUnits:String(out),minimumOutputUnits:String(minimum),
    approvalUnits:order.inputUnits,quotedFeeUsdcUnits:'0',simulationIncomplete:false,
    permitDeadlineSeconds:String(deadline),reviewedEnvelope:true,signatureVerified:false,
    needsFunding:false,fundingSource:'base-stock'} as const
}
