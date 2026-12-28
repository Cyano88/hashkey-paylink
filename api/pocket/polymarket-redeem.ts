import {randomUUID} from 'node:crypto'
import {createPublicClient,http,parseAbi,encodeFunctionData,getAddress,maxUint256,recoverTypedDataAddress,parseEventLogs,erc20Abi,type Hex,type Address} from 'viem'
import {mutateDurableJson,readDurableJson} from '../render-durable-store.js'
import {permissionBatch} from './polymarket-permission.js'
import {depositRelay,RelayRefused,expiredUnused,walletDeadlineSeconds} from './polymarket-withdraw.js'
import {positions} from './polymarket-positions.js'
import {cash} from './polymarket-cash.js'
export const positionManager=getAddress('0x006F54F7f9A22e0000CC2AB60031000000ae9fEF')
export const redemptionRouter=getAddress('0x12121212006e4CD160D18e3f00711DA5c3372600')
export function redemptionBatch(deposit:Address,token:string,units:string,nonce:string,deadline:string,approved:boolean){
 const id=BigInt(token),index=id&255n
 if(id<256n||id>maxUint256||index>1n||BigInt(units)<=0n||BigInt(units)>maxUint256||typeof approved!=='boolean')throw Error('Invalid position')
 const conditionId=('0x'+(id>>8n).toString(16).padStart(62,'0')) as Hex
 const grant=(enabled:boolean)=>({target:positionManager,value:'0',data:encodeFunctionData({abi:parseAbi(['function setApprovalForAll(address operator,bool approved)']),functionName:'setApprovalForAll',args:[redemptionRouter,enabled]})})
 const redeem={target:redemptionRouter,value:'0',data:encodeFunctionData({abi:parseAbi(['function redeem(bytes31 conditionId,uint256 outcomeIndex,uint256 amount)']),functionName:'redeem',args:[conditionId,index,BigInt(units)]})}
 const batch=permissionBatch(deposit,'SELL',nonce,deadline)
 return {...batch,message:{...batch.message,calls:approved?[redeem]:[grant(true),redeem,grant(false)]}}
}

export function redemptionProof(logs:import('viem').Log[],wallet:Address,token:bigint,units:bigint){
 const owner=getAddress(wallet)
 const moves=parseEventLogs({abi:parseAbi(['event TransferSingle(address indexed operator,address indexed from,address indexed to,uint256 id,uint256 value)']),logs})
  .filter(e=>getAddress(e.address)===positionManager&&e.args.id===token&&e.args.value===units)
 const sent=moves.find(e=>getAddress(e.args.operator)===redemptionRouter&&getAddress(e.args.from)===owner)
 if(!sent)return
 const burned=moves.find(e=>getAddress(e.args.from)===getAddress(sent.args.to)&&BigInt(e.args.to)===0n)
 if(!burned)return
 const paid=parseEventLogs({abi:erc20Abi,eventName:'Transfer',logs}).filter(e=>
    getAddress(e.address)===getAddress(cash.token)&&BigInt(e.args.from)===0n&&getAddress(e.args.to)===owner&&
    e.args.value>0n&&e.args.value<=units)
 if(paid.length===1)return paid[0].args.value
}
type Job={id:string;token:string;units:string;nonce:string;deadline:string;approved:boolean;state:'sign'|'checking'|'failed'|'confirmed';relayId?:string;receipt?:{creditedUnits:string;hash:Hex;at:number}}
function check(ok:unknown):asserts ok{if(!ok)throw Error('Redemption unavailable')}
export function redemption(w:{address:Address;deposit:Address;id:string},approve:(proof:string,id:string)=>Promise<boolean>){
 const url=process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL
 check(url?.startsWith('https://'))
 const rpc=createPublicClient({transport:http(url,{retryCount:0,timeout:6000})})
 const key='pocket:pm-redeem:v1:'+getAddress(w.deposit)
 const view=(j:Job)=>({id:j.id,state:j.state,token:j.token,units:j.units,approved:j.approved,deadline:j.deadline,nonce:j.nonce,...(j.state==='confirmed'&&j.receipt&&{receipt:j.receipt})})
 async function load(id:string){
  const j=await readDurableJson<Job>(key)
  check(j&&j.id===id)
  return j
 }
 function update(j:Job,patch:Partial<Job>){
  return mutateDurableJson<Job>(key,old=>{
   check(old&&old.id===j.id&&old.state===j.state)
   return {...old,...patch}
  })
 }
 async function status(id:string){
  const j=await load(id)
  if(j.state!=='checking')return view(j)
  if(j.relayId){
   const rows=await depositRelay.lookup(j.relayId)
   const row=Array.isArray(rows)&&rows.find(r=>r.transactionID===j.relayId)
   if(row&&['STATE_FAILED','STATE_INVALID'].includes(row.state))return view(await update(j,{state:'failed'}))
   if(row&&/^0x[0-9a-f]{64}$/i.test(row.transactionHash)&&['STATE_CONFIRMED','STATE_MINED'].includes(row.state)){
    check(await rpc.getChainId()===137)
    const receipt=await rpc.getTransactionReceipt({hash:row.transactionHash})
    if(receipt.status==='reverted')return view(await update(j,{state:'failed'}))
    const credit=redemptionProof(receipt.logs,w.deposit,BigInt(j.token),BigInt(j.units))
    if(credit){
     const record={token:j.token,shares:Number(j.units)/1e6,usd:Number(credit)/1e6}
     await mutateDurableJson<typeof record[]>('pocket:pm-outcomes:v1:'+getAddress(w.deposit),prev=>
       [record,...(prev??[]).filter(x=>x.token!==record.token)].slice(0,250))
     return view(await update(j,{state:'confirmed',receipt:{creditedUnits:String(credit),hash:receipt.transactionHash,at:Date.now()}}))
    }
   }
  }
  if(Date.now()>Number(j.deadline)*1000&&await expiredUnused(w.deposit,j.nonce,j.deadline))return view(await update(j,{state:'failed'}))
  return view(j)
 }
 async function prepare(token:string,proof:string){
  check(proof&&await approve(proof,w.id))
  const old=await readDurableJson<Job>(key)
  if(old?.state==='checking'){
   const result=await status(old.id)
   if(result.state==='checking'||result.token===token&&result.state==='confirmed')return result
  }
  let cursor=''
  for(let page=0;page<20;page++){
   const r=await positions(w.deposit,'current',cursor)
   const p=r.items.find((x:{token:string})=>x.token===token)
   if(p){
    check(p.status==='REDEEMABLE'&&(p.value??0)>0&&(p.shares??0)>0&&(BigInt(token)>>8n)===(BigInt(p.condition)>>8n))
    break
   }
   check(r.next&&page<19)
   cursor=r.next
  }
  check(await rpc.getChainId()===137)
  const abi=parseAbi(['function balanceOf(address owner,uint256 id) view returns (uint256)','function isApprovedForAll(address owner,address operator) view returns (bool)'])
  const [amount,approved,nonce]=await Promise.all([
   rpc.readContract({address:positionManager,abi,functionName:'balanceOf',args:[w.deposit,BigInt(token)]}),
   rpc.readContract({address:positionManager,abi,functionName:'isApprovedForAll',args:[w.deposit,redemptionRouter]}),
   depositRelay.nonce(w.address)])
  const deadline=String(Math.floor(Date.now()/1000)+walletDeadlineSeconds),units=String(amount)
  redemptionBatch(w.deposit,token,units,nonce,deadline,approved)
  return view(await mutateDurableJson<Job>(key,prev=>{
   check(prev?.state!=='checking'&&prev?.id===old?.id)
   return {state:'sign',id:randomUUID(),nonce,units,token,deadline,approved}
  }))
 }
 async function submit(id:string,signature:Hex){
  const j=await load(id)
  if(j.state!=='sign')return view(j)
  const batch=redemptionBatch(w.deposit,j.token,j.units,j.nonce,j.deadline,j.approved)
  if(signature.endsWith('00')||signature.endsWith('01'))signature=(signature.slice(0,-2)+(signature.endsWith('00')?'1b':'1c')) as Hex
  check(await recoverTypedDataAddress({...batch,signature})===getAddress(w.address))
  check(await depositRelay.nonce(w.address)===j.nonce)
  const send=await depositRelay.prepare(JSON.stringify({type:'WALLET',from:w.address,to:depositRelay.factory,nonce:j.nonce,signature,
   depositWalletParams:{depositWallet:w.deposit,deadline:j.deadline,calls:batch.message.calls}}))
  check(Number(j.deadline)*1000>Date.now()+5000)
  const pending=await update(j,{state:'checking'})
  try{
   const relayId=(await send()).transactionID
   check(typeof relayId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(relayId))
   return view(await update(pending,{relayId}))
  }catch(error){
   if(error instanceof RelayRefused)return view(await update(pending,{state:'failed'}))
   return view(pending)
  }
 }
 return {prepare,submit,status}
}
