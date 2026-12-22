import {Interface,Transaction,keccak256,type Provider} from 'ethers'
import type {BaseReleaseRuntime} from './base-stock-releases.js'

const abi=new Interface([
 'function treasury() view returns(address)',
 'function gifts(bytes32) view returns(address,uint64,bool,address,address,uint256)',
 'function release(bytes32)',
 'event Released(bytes32 indexed id,address indexed recipient,address indexed asset,uint256 units)',
 'event Transfer(address indexed from,address indexed to,uint256 value)'
])
type Chain=Pick<Provider,'getNetwork'|'getBlock'|'getCode'|'call'|'getTransactionReceipt'|'getTransaction'|'broadcastTransaction'> & Partial<Pick<Provider,'getTransactionCount'>>
type Config={
 provider:Chain
 deployment:BaseReleaseRuntime['deployment']
 recipientOnly?:boolean
 payer?:string
 // A permanent block must be an explicit issuer decision, never a timeout or RPC revert.
 eligibility:(id:string)=>Promise<boolean|'blocked'>
 // Confirmed event index for claims made independently. Do not scan the chain per job.
 claimHash:(id:string)=>Promise<string|null>
 // Look up an already prepared release in the payer's durable store. No user wallet credentials.
 restoreRelease?:(hash:string)=>Promise<string|null>
 prepareRelease?:(request:{chainId:8453;from:string;to:string;data:string;value:0n})=>Promise<{hash:string}>
}
const validHash=(value:string)=>/^0x[0-9a-f]{64}$/i.test(value)&&BigInt(value)!==0n
export function baseReleaseRuntime(config:Config):BaseReleaseRuntime{
 const {provider,deployment}=config
 const payer=config.payer??""
 if(!config.recipientOnly&&(!/^0x[0-9a-f]{40}$/i.test(payer)||BigInt(payer)===0n))throw Error('Invalid Base release payer')
 const to=deployment.escrow
 const finalized=async()=>{
  const block=await provider.getBlock('finalized')
  if(!block?.hash||!Number.isSafeInteger(block.number)||block.number<=0)throw Error('Missing finalized Base block')
  return block.number
 }
 const call=async(name:string,args:string[],blockTag:number)=>{
  const result=await provider.call({to,data:abi.encodeFunctionData(name,args),blockTag})
  return abi.decodeFunctionResult(name,result)
 }
 const receipt=async(hash:string)=>{
  if(!validHash(hash))return null
  const r=await provider.getTransactionReceipt(hash)
  if(!r||r.hash!==hash||!Number.isSafeInteger(r.blockNumber)||r.blockNumber<=0||
     (r.status!==0&&r.status!==1)||r.blockNumber>await finalized())return null
  const block=await provider.getBlock(r.blockNumber)
  if(!block?.hash||block.hash!==r.blockHash)return null
  return {...r,status:r.status,hash:r.hash,logs:r.logs}
 }
 const request=(id:string)=>({chainId:8453 as const,from:payer,to,value:0n as const,data:abi.encodeFunctionData('release',[id])})
 async function exactOperation(id:string,hash:string){
    if(config.recipientOnly||!config.restoreRelease)return null
    const original=await config.restoreRelease(hash)
    if(!original)return null
    if(keccak256(original)!==hash)return null
    const tx=Transaction.from(original)
    if(tx.chainId!==8453n||tx.value!==0n||tx.to?.toLowerCase()!==to.toLowerCase()||
       tx.from?.toLowerCase()!==payer.toLowerCase()||tx.data!==request(id).data)return null
    return {hash,broadcast:async()=>{
     const sent=await provider.broadcastTransaction(original)
     if(sent.hash!==hash)throw Error('Release transaction mismatch')
    }}
 }
 return {
  deployment,
  async verifyDeployment(){
   if((await provider.getNetwork()).chainId!==8453n)throw Error('Wrong Base network')
   const block=await finalized()
   const code=await provider.getCode(to,block)
   if(code==='0x')throw Error('Missing Base escrow')
   const [treasury]=await call('treasury',[],block)
   return {chainId:8453,escrow:to,treasury,codeHash:keccak256(code)}
  },
  adapter:{
   async readConfirmed(id){
    const [,unlockAt,released,recipient,asset,units]=await call('gifts',[id],await finalized())
    return {unlockAt:Number(unlockAt),released,recipient,asset,units}
   },
   async canRelease(id){
    const eligible=await config.eligibility(id)
    if(eligible!==true)return eligible
    await provider.call(request(id))
    return true
   },
   async restore(id,hash){
    if(!validHash(hash)||await provider.getTransaction(hash))return null
    return exactOperation(id,hash)
   },
   async prepare(id){
    if(config.recipientOnly||!config.prepareRelease)throw Error('Gift requires recipient approval')
    const {hash}=await config.prepareRelease(request(id))
    const saved=validHash(hash)?await exactOperation(id,hash):null
    if(!saved)throw Error('Base release not recoverable')
    return saved
   },
   receipt,
   async delivery(id,hash){
    let r=hash?await receipt(hash):null
    if(r?.status!==1){
     const found=await config.claimHash(id)
     r=found?await receipt(found):null
    }
    if(!r||r.status!==1)return null
    const events=[]
    for(const log of r.logs){
     if(log.removed||log.transactionHash!==r.hash||log.blockHash!==r.blockHash)continue
     const parsed=abi.parseLog(log)
     if(!parsed)continue
     const base={hash:r.hash,address:log.address,name:parsed.name}
     if(parsed.name==='Released'){
      const [id,recipient,asset,units]=parsed.args
      events.push({...base,id,recipient,asset,units})
     }else if(parsed.name==='Transfer'){
      const [from,recipient,units]=parsed.args
      events.push({...base,from,recipient,units})
     }
    }
    return {status:1,hash:r.hash,events}
   }
  }
 }
}
