import {Interface,Transaction,keccak256} from 'ethers'
import type {BaseGiftInfrastructure} from './base-stock-provider.js'
import type {stockCodeFunding} from './base-code-funding.js'
import type {PoolClient} from 'pg'

// Bound remote reads while holding the shared payer lock. Never race a
// signing or broadcast operation against a timer.
async function read<T>(request:Promise<T>):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined
 try{return await Promise.race([request,new Promise<never>((_,reject)=>{
  timer=setTimeout(()=>reject(Error('Refund read deferred')),15000)
 })])}finally{clearTimeout(timer)}
}
const abi=new Interface(['function refund(bytes32 id)'])
type DB=Pick<PoolClient,'query'>
type Funding=Awaited<ReturnType<typeof stockCodeFunding>>
// Run under the release payer's session lock. Never create another operation
// until a finalized revert or consumed nonce proves the old transaction cannot land.
export async function drainCodeRefunds(db:DB,input:BaseGiftInfrastructure & Required<Pick<BaseGiftInfrastructure,'payer'|'prepareRelease'|'restoreRelease'>>,escrow:string,
 funding:Funding,verify:()=>Promise<boolean>,now=Math.floor(Date.now()/1000)){
 const {rows}=await db.query(`SELECT pool,tx,attempts FROM pocket_base_code_refunds
   WHERE escrow=$1 AND due<=$2 ORDER BY due,pool LIMIT 6`,[escrow,now])
 if(!rows.length)return
 if(!await read(verify()))throw Error('Invalid refund deployment')
 const {provider,payer}=input
 const block=await read(provider.getBlock('finalized'))
 if(!block?.hash||!Number.isSafeInteger(block.timestamp))throw Error('Missing Base finality')
 for(const {pool,tx,attempts} of rows){
  const save=async(hash:string|null,due:number|null)=>db.query(`UPDATE pocket_base_code_refunds
    SET tx=$3,due=$4 WHERE escrow=$1 AND pool=$2 AND attempts=$5`,[escrow,pool,hash,due,attempts+1])
  const next=now+Math.min(3600,60*2**Math.min(attempts,6))
  const lease=await db.query(`UPDATE pocket_base_code_refunds SET attempts=attempts+1,due=$3
   WHERE escrow=$1 AND pool=$2 AND due<=$4 AND attempts=$5 RETURNING expiry`,[escrow,pool,next,now,attempts])
  if(!lease.rows.length)continue
  try{
   const expiry=Number(lease.rows[0].expiry)
   if(block.timestamp<expiry)continue
   const gift=await read(funding.funded(pool))
   if(!gift){
    // A reserved approval may have been abandoned before submission.
    if(await read(funding.absent(pool,expiry)))await save(tx,null)
    continue
   }
   if(gift.expiry!==expiry)throw Error('Unexpected expiry')
   if(!gift.remaining){await save(tx,null);continue}
   if(tx){
    const receipt=await read(provider.getTransactionReceipt(tx))
    if(receipt){
     if(receipt.status===0&&receipt.hash===tx&&receipt.blockNumber<=block.number&&
        (await read(provider.getBlock(receipt.blockNumber)))?.hash===receipt.blockHash)await save(null,next)
     continue
    }
    if(await read(provider.getTransaction(tx)))continue
   }
   const request={chainId:8453 as const,from:payer,to:escrow,data:abi.encodeFunctionData('refund',[pool]),value:0n as const}
   await read(provider.call(request))
   const hash=tx??(await input.prepareRelease(request)).hash
   if(!/^0x[0-9a-f]{64}$/.test(hash)||BigInt(hash)===0n)throw Error('Invalid refund hash')
   if(!tx&&(await save(hash,next)).rowCount!==1)continue
   const raw=await read(input.restoreRelease(hash))
   if(!raw||keccak256(raw)!==hash)throw Error('Missing signed refund')
   const signed=Transaction.from(raw)
   if(signed.chainId!==8453n||signed.to!==escrow||signed.value!==0n||signed.data!==request.data||
     signed.from?.toLowerCase()!==payer.toLowerCase())throw Error('Refund mismatch')
   if(tx&&provider.getTransactionCount){
    // The nonce must be spent at the same canonical finalized block.
    const nonce=await read(provider.getTransactionCount(payer,block.number))
    if(Number.isSafeInteger(nonce)&&nonce>signed.nonce){
     if((await read(provider.getBlock(block.number)))?.hash===block.hash)await save(null,next)
     continue
    }
   }
   if(tx&&(await save(hash,next)).rowCount!==1)continue
   if((await provider.broadcastTransaction(raw)).hash!==hash)throw Error('Refund hash mismatch')
  }catch{console.warn('[stock-codes] refund deferred')}
 }
}