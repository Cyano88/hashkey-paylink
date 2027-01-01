import {Contract,JsonRpcProvider,Wallet,ZeroAddress,getAddress,id,keccak256} from 'ethers'
import type {PoolClient} from 'pg'
import type {Address,Hex} from 'viem'
import {queryDurablePostgres} from '../../render-durable-store.js'
import {consumePocketPaymentApproval} from '../payment-security.js'
import {baseStocks} from '../base-stock-assets.js'
import {stockStatus} from '../base-stock-registry.js'
import {createBaseGiftProvider,baseDirectory} from './base-stock-provider.js'
import {bootBaseStockGifts} from './base-stock-mobile.js'
import {stockCodeFunding,finalizedCodeAbsence} from './base-code-funding.js'
import {stockCodes} from './base-stock-codes.js'
import {durableGiftCodeStore} from './code-store.js'
import {circleCodeRoutes} from './base-stock-code-routes.js'
import {installBaseCodeRoutes} from './index.js'

type ContractPin={address:Address;codeHash:Hex;block:number}
type Pins={chainId:number;direct:ContractPin;codes:ContractPin;giftCodeSigner:string;pauseGuardian:string;treasury:Address}
const tokenAbi=['function uiMultiplier() view returns(uint256)','function balanceOf(address) view returns(uint256)']
export async function startBaseGifts(pins:Pins|null){
 if(!pins||process.env.POCKET_BASE_STOCK_GIFTS!=='1'||process.env.POCKET_BASE_GIFTS_DISABLED==='true')return false
 const env=process.env,secret=env.POCKET_ARC_GIFT_AUTHORITY_KEY,key=env.POCKET_ARC_GIFT_IDENTITY_KEY
 const days=Number(env.POCKET_STOCK_GIFT_CLAIM_DAYS),limit=Number(env.POCKET_STOCK_GIFT_MAX_RECIPIENTS)
 if(!env.PRIVATE_RPC_URL||env.POCKET_BASE_STOCK_SPONSORSHIP_VERIFIED!=='true'||!secret||!key||
  !/^[a-f0-9]{64}$/i.test(key)||BigInt('0x'+key)===0n||secret.replace(/^0x/,'').toLowerCase()===key.toLowerCase()||
  !Number.isSafeInteger(days)||days<1||!Number.isSafeInteger(limit)||limit<1)return false
 const signer=new Wallet(secret)
 if(signer.address!==pins.giftCodeSigner||pins.chainId!==8453)throw Error('Wrong stock gift authority')
 const provider=new JsonRpcProvider(env.PRIVATE_RPC_URL,8453)
 const db={query:queryDurablePostgres as PoolClient['query']}
 const {direct,codes,treasury}=pins
 const registry=new Contract(direct.address,[
  'function gifts(bytes32) view returns(address,uint64,bool,address,address,uint256)',
  'function treasury() view returns(address)','function guardian() view returns(address)',
  'function feeFor(uint256) view returns(uint256)','function fundingPaused() view returns(bool)',
  'function supported(address) view returns(bool)'],provider)
 const pool=new Contract(codes.address,[
  'function registry() view returns(address)','function authority() view returns(address)',
  'function pools(bytes32) view returns(address sender,address asset,address recipient,uint128 units,uint64 unlockAt,uint64 expiry,uint32 remaining,uint32 claimed)',
  'function accounts(bytes32,bytes32) view returns(bool)','function claimRatio(bytes32,bytes32) view returns(uint256)'],provider)
 async function head(){
  const b=await provider.getBlock('finalized')
  if(!b?.hash||b.number<Math.max(direct.block,codes.block)||(await provider.getNetwork()).chainId!==8453n)throw Error('Base not ready')
  return b.number
 }
 async function verifyDeployment(){
  const blockTag=await head()
  const [a,b]=await Promise.all([direct,codes].map(p=>provider.getCode(p.address,blockTag)))
  return keccak256(a)===direct.codeHash&&keccak256(b)===codes.codeHash
 }
 if(!await verifyDeployment()||await registry.treasury()!==treasury||await registry.guardian()!==pins.pauseGuardian||
    await registry.feeFor(10000n)!==50n||await pool.registry()!==direct.address||await pool.authority()!==signer.address)
   throw Error('Base stock gift pins differ')
 const wallet=baseDirectory.wallet
 async function eligible(owner:string,value:string){
  const symbol=Object.keys(baseStocks).find(s=>s===value||baseStocks[s].address.toLowerCase()===value.toLowerCase())
  return !!owner&&!!symbol&&await stockStatus(symbol,baseStocks[symbol])==='active'
 }
 async function simulate(from:string,data:string){
  await provider.call({from,to:from,data,value:0n})
  return true
 }
 const funding=await stockCodeFunding({db,escrow:codes.address,claimDays:days,maxRecipients:limit,eligible,
  async recipient(handle){
   const owner=await baseDirectory.ownerOf(handle)
   if(!owner)throw Error('Recipient unavailable')
   return {owner,address:(await wallet(owner)).address}
  },
  async snapshot(owner,asset){
   const link=await wallet(owner),token=new Contract(asset,tokenAbi,provider)
   const blockTag=await provider.getBlockNumber()
   const [balance,ratio,supported,paused]=await Promise.all([token.balanceOf(link.address,{blockTag}),token.uiMultiplier({blockTag}),
    registry.supported(asset,{blockTag}),registry.fundingPaused({blockTag})])
   if(!supported||paused||ratio<=0n)throw Error('Funding unavailable')
   return {chainId:8453,sender:getAddress(link.address),walletId:link.id,balance,ratio,fee:units=>registry.feeFor(units,{blockTag})}
  },
  async finalized(gift){
   const p=await pool.pools(gift,{blockTag:await head()})
   if(p.sender===ZeroAddress)return null
   return {sender:p.sender,asset:p.asset,recipient:p.recipient,units:p.units,unlockAt:Number(p.unlockAt),expiry:Number(p.expiry),remaining:Number(p.remaining),claimed:Number(p.claimed)}
  },absentAtFinality:finalizedCodeAbsence(provider,codes.codeHash)})
 const service=stockCodes({store:durableGiftCodeStore,key:()=>Buffer.from(key,'hex'),escrow:codes.address,authority:signer.address,
  funded:funding.funded,wallet:async owner=>(await wallet(owner)).address,eligible,
  async claimed(gift,account,_wallet,asset){
   if(!asset)throw Error('Missing stock')
   const blockTag=await head(),claimed=await pool.accounts(gift,account,{blockTag})
   const ratio=claimed?await pool.claimRatio(gift,account,{blockTag}):await new Contract(asset,tokenAbi,provider).uiMultiplier({blockTag})
   return {claimed,ratio}
  },
  sign:(domain,schema,value)=>signer.signTypedData(domain,schema,value)})
 const routes=await circleCodeRoutes({funding,codes:service,escrow:codes.address,verifyDeployment,simulate})
 // Locate a one-way state transition only after finality. A single-block log query
 // keeps recovery independent of wallet credentials and RPC log range limits.
 async function event(gift:string,release:boolean){
  let low=direct.block,high=await head()
  async function exists(blockTag:number){
   const state=await registry.gifts(gift,{blockTag})
   return release?state[2]===true:state[0]!==ZeroAddress
  }
  if(!await exists(high))return null
  while(low<high){
   const mid=Math.floor((low+high)/2)
   if(await exists(mid))high=mid
   else low=mid+1
  }
  const topic=id(release?'Released(bytes32,address,address,uint256)':'Funded(bytes32,address,address,address,uint256,uint256,uint64)')
  const logs=await provider.getLogs({address:direct.address,fromBlock:low,toBlock:low,topics:[topic,gift]})
  if(logs.length!==1||logs[0].removed)throw Error('Missing finalized stock gift event')
  return logs[0].transactionHash
 }
 const infra=createBaseGiftProvider(db,{
  provider,deployment:{escrow:direct.address,codeHash:direct.codeHash,treasury},
  recipientOnly:true,simulate,
  async canFund({owner,beneficiary,asset}){return await eligible(owner,asset)&&await eligible(beneficiary,asset)},
  async eligibility(gift){
   const g=await registry.gifts(gift,{blockTag:await head()})
   const row=await db.query("SELECT review::jsonb->>'beneficiary' AS owner FROM pocket_base_stock_funding WHERE escrow=$1 AND gift=$2",[direct.address.toLowerCase(),gift])
   return eligible(row.rows[0]?.owner,g[4])
  },
  claimHash:gift=>event(gift,true),
  async lookup({refId,walletId,sender}){
   const release=refId.startsWith('stock-claim:')
   const row=await db.query(release?
    'SELECT c.gift,c.created_at FROM pocket_base_stock_claims c JOIN pocket_base_stock_releases r ON r.id=c.gift AND r.escrow=c.escrow WHERE c.escrow=$1 AND c.request=$2 AND c.wallet=$3 AND r.recipient=lower($4)':
    "SELECT gift FROM pocket_base_stock_funding WHERE escrow=$1 AND attempt=$2 AND review::jsonb->>'walletId'=$3 AND lower(review::jsonb->>'sender')=lower($4)",
    [direct.address.toLowerCase(),refId.split(':')[1],walletId,sender])
   if(!row.rows[0])throw Error('Unknown stock gift')
   const hash=await event(row.rows[0].gift,release)
   return hash?{status:'submitted',hash}:{status:'pending'}
  }
 })
 await bootBaseStockGifts(db,infra,consumePocketPaymentApproval)
 installBaseCodeRoutes(routes)
 return true
}
