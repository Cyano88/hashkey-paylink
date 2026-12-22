import {createPublicClient,erc20Abi,getAddress,http,zeroAddress,type Address} from 'viem'
import {polygon} from 'viem/chains'
import {cash} from './polymarket-cash.js'

// Read the token held by the deposit wallet. This is neither a fill check nor trading allowance.
export function balanceReader(url:string){
  const rpc=createPublicClient({chain:polygon,transport:http(url,{retryCount:0,timeout:5000,batch:true})})
  const token=getAddress(cash.token)
  let verified:Promise<void>|undefined
  const pending=new Map<Address,Promise<string>>()
  async function validate(){
    const [chain,decimals]=await Promise.all([rpc.getChainId(),rpc.readContract({abi:erc20Abi,address:token,functionName:'decimals'})])
    if(chain!==137||decimals!==6)throw Error('Unexpected collateral network or precision')
  }
  async function read(wallet:Address){
    if(!verified)verified=validate().catch(e=>{verified=undefined;throw e})
    await verified
    const amount=await rpc.readContract({abi:erc20Abi,address:token,functionName:'balanceOf',args:[wallet],blockTag:'latest'})
    return amount.toString()
  }
  return async (wallet:Address)=>{
    const account=getAddress(wallet)
    if(account===zeroAddress)throw Error('Invalid wallet')
    const active=pending.get(account)
    if(active)return active
    const task=read(account)
    pending.set(account,task)
    try{return await task}finally{pending.delete(account)}
  }
}

let reader:ReturnType<typeof balanceReader>|undefined
export function marketBalance(wallet:Address){
  const url=process.env.POLYMARKET_RPC_URL?.trim()||process.env.POLYGON_RPC_URL?.trim()
  if(!url?.startsWith('https://'))throw Error('Balance provider unavailable')
  reader??=balanceReader(url)
  return reader(wallet)
}
