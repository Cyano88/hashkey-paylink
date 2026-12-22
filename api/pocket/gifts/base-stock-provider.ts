import {randomBytes,randomUUID} from 'node:crypto'
import {Interface,keccak256} from 'ethers'
import {parseUnits,type Address,type Hex} from 'viem'
import {isPocketId} from '../../../src/pocket/lib/pocketId.js'
import {baseStocks} from '../base-stock-assets.js'
import {baseGiftId,planBaseStockGift} from './base-stock-funding.js'
import type {BaseGiftProvider,bootBaseStockGifts} from './base-stock-mobile.js'

type Db=Parameters<typeof bootBaseStockGifts>[0]
type Intent=Parameters<typeof planBaseStockGift>[0] & {recipientId?:string}
type Wallet={address:Address;id:string}
type Directory={ownerOf(id:string):Promise<string|undefined>;wallet(owner:string):Promise<Wallet>}
export type BaseGiftInfrastructure=Omit<BaseGiftProvider,'prepare'|'approved'|'snapshot'> & {
 canFund(input:{owner:string;beneficiary:string;asset:Address;recipient:Address}):Promise<boolean>
}

const chainAbi=new Interface([
 'function balanceOf(address) view returns(uint256)',
 'function allowance(address,address) view returns(uint256)',
 'function uiMultiplier() view returns(uint256)',
 'function supported(address) view returns(bool)',
 'function fundingPaused() view returns(bool)',
 'function feeFor(uint256) view returns(uint256)',
 'function treasury() view returns(address)',
 'function gifts(bytes32) view returns(address,uint64,bool,address,address,uint256)'
])
export const baseDirectory:Directory={
 async ownerOf(id){
  const {localCurrencyProfileRepository}=await import('../../local-currency-profile.js')
  return (await localCurrencyProfileRepository.getByPocketId(id))?.privyUserId
 },
 async wallet(owner){
  const {circleLinkKey,readCircleLink}=await import('../../privy-circle-link.js')
  const row=await readCircleLink(circleLinkKey(owner,'base','payment'))
  if(!row||row.privyUserId!==owner||row.chain!=='base'||row.purpose!=='payment'||
    row.circleBlockchain!=='BASE'||!row.circleWalletId||!row.circleWalletAddress)throw Error('Base wallet unavailable')
  return {address:row.circleWalletAddress as Address,id:row.circleWalletId}
 }
}
const same=(a:string,b:string)=>a.toLowerCase()===b.toLowerCase()

export function createBaseGiftProvider(db:Db,infra:BaseGiftInfrastructure,links:Directory=baseDirectory):BaseGiftProvider{
 const {deployment,provider}=infra
 if(typeof infra.canFund!=='function')throw Error('Stock gift eligibility unavailable')
 const escrow=deployment.escrow
 async function parties(owner:string,id:string){
  if(!owner||!isPocketId(id))throw Error('Invalid Pocket ID')
  const beneficiary=await links.ownerOf(id)
  if(!beneficiary||beneficiary===owner)throw Error('Choose another recipient')
  const [wallet,recipient]=await Promise.all([links.wallet(owner),links.wallet(beneficiary)])
  return {wallet,recipient,beneficiary}
 }
 async function bind(g:Intent){
  if(!g.recipientId)throw Error('Missing recipient')
  const p=await parties(g.ownerId,g.recipientId)
  if((g.beneficiary!==undefined&&g.beneficiary!==p.beneficiary)||p.wallet.id!==g.walletId||!same(p.wallet.address,g.sender)||!same(p.recipient.address,g.recipient))
   throw Error('Gift wallet changed')
  return p.beneficiary
 }
 async function read(to:Address,name:string,args:unknown[],blockTag:number){
  const result=await provider.call({to,data:chainAbi.encodeFunctionData(name,args),blockTag})
  return chainAbi.decodeFunctionResult(name,result)[0]
 }
 async function snapshot(g:Intent,requested?:bigint){
  const beneficiary=await bind(g)
  if(!await infra.canFund({owner:g.ownerId,beneficiary,asset:g.asset,recipient:g.recipient}))
   throw Error('Stock gift unavailable')
  if((await provider.getNetwork()).chainId!==8453n)throw Error('Expected Base')
  const block=await provider.getBlock('latest')
  if(!block?.hash)throw Error('Missing Base block')
  const at=(to:Address,name:string,...args:unknown[])=>read(to,name,args,block.number)
  // Resolve requested shares once using the same block as fee and allowance.
  // Subsequent authorization must preserve both raw units and the multiplier.
  const multiplier:bigint=await at(g.asset,'uiMultiplier')
  if(multiplier<=0n)throw Error('Stock conversion unavailable')
  if(requested!==undefined){
   g.units=(requested*10n**18n+multiplier-1n)/multiplier
   if(g.units*multiplier/10n**18n>requested)g.units--
  }
  const [code,treasury,supported,paused,sender,fee,allowance,balance]=await Promise.all([
   provider.getCode(escrow,block.number),at(escrow,'treasury'),at(escrow,'supported',g.asset),
   at(escrow,'fundingPaused'),at(escrow,'gifts',baseGiftId(g.sender,g.salt)),at(escrow,'feeFor',g.units),
   at(g.asset,'allowance',g.sender,escrow),at(g.asset,'balanceOf',g.sender)
  ])
  return {chainId:8453,escrow,treasury,codeHash:keccak256(code) as Hex,blockTime:block.timestamp,
   supported,paused,exists:BigInt(sender)!==0n,fee,allowance,balance,multiplier,recipient:g.recipient,eligible:true}
 }
 return {
  ...infra,snapshot,claimWallet:owner=>links.wallet(owner),
  async prepare(owner,{symbol,shares,recipient:recipientId,unlockAt,message}){
   if(!Object.prototype.hasOwnProperty.call(baseStocks,symbol))throw Error('Unknown stock')
   const asset=baseStocks[symbol].address as Address
   const {wallet,recipient,beneficiary}=await parties(owner,recipientId)
   const intent:Intent={ownerId:owner,attemptId:randomUUID(),walletId:wallet.id,sender:wallet.address,
    deadline:Math.min(unlockAt==='instant'?Infinity:Number(unlockAt),Math.floor(Date.now()/1000)+120),
    asset,recipientId,beneficiary,message,instant:unlockAt==='instant'||undefined,recipient:recipient.address,units:0n,
    unlockAt:unlockAt==='instant'?0:Number(unlockAt),salt:('0x'+randomBytes(32).toString('hex')) as Hex,multiplier:0n}
   const state=await snapshot(intent,parseUnits(shares,8))
   intent.multiplier=state.multiplier
   const plan=planBaseStockGift(intent,deployment,state)
   return {intent,recipientId,plan,expiresAt:intent.deadline,state}
  },
  async approved(owner,attempt){
   const result=await db.query(`SELECT review,issuing_until FROM pocket_base_stock_funding
    WHERE escrow=$1 AND attempt=$2 AND review::jsonb->>'ownerId'=$3
    AND state IN ('reviewed','pending') AND tx IS NULL`,[escrow.toLowerCase(),attempt,owner])
   const record=result.rows[0]
   if(!record)return null
   const r=JSON.parse(record.review)
   const intent:Intent={...r,units:BigInt(r.units),multiplier:BigInt(r.multiplier)}
   await bind(intent)
   return {intent,expiresAt:Number(record.issuing_until),
    plan:{id:r.id,fee:BigInt(r.fee),total:BigInt(r.total),callData:r.callData}}
  }
 }
}
