import {marketBlockTag} from './polymarket-finality.js'
import {createPublicClient,http,type Address,type Hex} from 'viem'
import {base,cash,bridgeMinimum,bridgeRequest,cashDependencies} from './polymarket-cash.js'
import {marketBalance} from './polymarket-balance.js'
import {createFunding} from './polymarket-funding.js'
import {withdrawals} from './polymarket-withdraw.js'
import {gatewayBaseUsdcBalance} from '../circle-solana-email.js'

type Account={owner:Address;market:Address;base:Address}
type Input={action:string;direction:'fund'|'withdraw';id?:string;expires?:string;amount?:string;signature?:Hex}
const budget=new Map<string,{start:number;count:number}>()
export function permitBridgeRequest(id:string,now=Date.now()){
 const prior=budget.get(id)
 if(prior&&prior.start+60000>now)return ++prior.count<=24
 if(budget.size>=2048)budget.delete(budget.keys().next().value!)
 budget.set(id,{start:now,count:1})
 return true
}
const commands={balances:[],recheck:['id'],resume:['id','expires'],quote:['amount'],review:['amount'],authorize:['id'],submit:['id','signature'],status:['id']}
export function requestValid(input:Input){
 if(!input||typeof input.action!=='string'||!Object.hasOwn(commands,input.action)||!['fund','withdraw'].includes(input.direction))return false
 const args=commands[input.action as keyof typeof commands] as string[]
 if((input.action==='resume'||input.action==='recheck')&&input.direction!=='fund')return false
 if(input.action==='resume'&&(typeof input.expires!=='string'||!/^\d{13}$/.test(input.expires)))return false
 return Object.keys(input).length===args.length+2&&args.every(k=>Object.hasOwn(input,k))&&
  (!args.includes('amount')||typeof input.amount==='string'&&/^[1-9]\d{0,17}$/.test(input.amount))&&
  (!args.includes('id')||typeof input.id==='string'&&/^[a-f0-9-]{36}$/i.test(input.id))&&
  (!args.includes('signature')||input.direction==='withdraw'&&typeof input.signature==='string'&&/^0x[a-f0-9]{130}$/i.test(input.signature))
}
let last=0
async function networks(){
 if(last>Date.now())return
 await Promise.all([base,cash].map(async asset=>{
  const url=asset===base?process.env.PRIVATE_RPC_URL:process.env.POLYMARKET_RPC_URL
  if(!url?.startsWith('https://'))throw Error()
  const client=createPublicClient({transport:http(url,{timeout:5000,retryCount:0})})
  const [id,block]=await Promise.all([client.getChainId(),client.getBlock({blockTag:marketBlockTag(Number(asset.chainId))})])
  if(String(id)!==asset.chainId||!block.hash||Number(block.timestamp)<Date.now()/1000-1200)throw Error()
 }))
 last=Date.now()+60000
}
export async function marketTransfer(user:string,a:Account,input:Input,token:string,proof:string){
 if(!requestValid(input))throw Error()
 const fund=input.direction==='fund'
 const api=createFunding(),withdraw=withdrawals()
 if(input.action==='balances'){
  const [available,balance,minIn,minOut,ok,pendingFund,pendingWithdraw]=await Promise.all([gatewayBaseUsdcBalance(a.base,'base'),marketBalance(a.market),bridgeMinimum(base),bridgeMinimum(cash),networks().then(()=>true,()=>false),api.pending(user,a),withdraw.pending(user,a)])
  return {pendingFund,pendingWithdraw,networkReady:ok,enabled:ok&&process.env.POCKET_POLYMARKET_TRANSFERS==='true',usdc:String(available),pusd:balance,minIn:String(Math.max(1000000,Math.ceil(minIn*1e6))),minOut:String(Math.max(1000000,Math.ceil(minOut*1e6)))}
 }
 if((input.action==='review'||input.action==='quote')&&BigInt(input.amount!)<1000000n)throw Error('Minimum transfer is one dollar')
 if(input.action==='quote'){
  const amount=input.amount!
  const min=await bridgeMinimum(fund?base:cash)
  if(BigInt(amount)<BigInt(Math.ceil(min*1e6)))throw Error()
  const q=await cashDependencies.quote(bridgeRequest(input.direction,amount,a))
  if(!q?.quoteId||typeof q.estToTokenBaseUnit!=='string'||!/^[1-9]\d{0,17}$/.test(q.estToTokenBaseUnit))throw Error()
  return {state:'estimate',amountUnits:amount,estimatedReceiveUnits:q.estToTokenBaseUnit}
 }
 if(input.action==='status'){
  const result=fund?await api.status(user,token,undefined,undefined,input.id):await withdraw.status(user,a,input.id!)
  if(!result)throw Error()
  const {challengeId:_,...safe}=result as typeof result&{challengeId?:string}
  return safe
 }
 if(process.env.POCKET_POLYMARKET_TRANSFERS!=='true')throw Error()
 if(input.action==='recheck'||input.action==='resume'){
  if(!fund||input.action==='resume'&&!proof)throw Error()
  await networks()
  return api.revisit(user,input.id!,token,input.action==='resume'?proof:undefined,input.expires)
 }
 if(input.action==='review'||input.action==='authorize'||input.action==='submit')await networks()
 if(input.action==='review'){
  const result=fund?await api.prepare(user,input.amount!):await withdraw.review(user,a,input.amount!)
  if(result.state!=='review'||result.amountUnits!==input.amount)throw Error()
  return result
 }
 if(input.action==='authorize'){
  if(!proof)throw Error()
  return fund?api.confirm(user,input.id!,token,proof):withdraw.authorize(user,a,input.id!,proof)
 }
 return withdraw.submit(user,a,input.id!,input.signature!)
}
