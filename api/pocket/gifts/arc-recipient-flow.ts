// Server-side rehearsal. The caller supplies authenticated owners and stored reviews,
// never an owner, wallet or reviewed plan taken from a client request.
import {encodeFunctionData,parseAbi,getAddress,zeroAddress,encodeAbiParameters,keccak256,type Address,type Hex} from 'viem'
import {arcPaymentWallet} from './arc-recipient.js'
import {multiGiftAccountId} from './multi-authorization.js'
import {circleLinkKey,type CircleLinkRecord} from '../../privy-circle-link.js'
import {isPocketId} from '../../../src/pocket/lib/pocketId.js'

type Directory={
  profile(id:string):Promise<{privyUserId:string}|undefined>
  wallet(key:string):Promise<CircleLinkRecord|null>
}
type Target=Awaited<ReturnType<typeof resolveWallet>>
export async function resolveWallet(owner:string,dir:Directory){
  const target=arcPaymentWallet(owner,await dir.wallet(circleLinkKey(owner,'arc')))
  if(!target)throw Error('Arc wallet unavailable')
  return Object.freeze(target)
}
function same(a:Target,b:Target){
  return a.owner===b.owner&&a.walletId===b.walletId&&a.address===b.address
}
export async function reviewRecipients(senderOwner:string,ids:string[],dir:Directory,mode:'private'|'community'='private'){
  if(mode==='community'?ids.length!==0:mode!=='private'||!ids.length)throw Error('Invalid gift audience')
  const sender=await resolveWallet(senderOwner,dir)
  const targets:Target[]=[]
  for(const raw of ids){
    const id=raw.trim().replace(/^@/,'').toLowerCase()
    if(!isPocketId(id))throw Error('Invalid Pocket ID')
    const user=await dir.profile(id)
    if(!user?.privyUserId)throw Error('Unknown Pocket ID')
    const target=await resolveWallet(user.privyUserId,dir)
    if([sender,...targets].some(t=>t.owner===target.owner||t.walletId===target.walletId||t.address===target.address))
      throw Error('Choose a different recipient')
    targets.push(target)
  }
  return Object.freeze({sender,mode,targets:Object.freeze(targets)})
}
type Plan={amount:bigint;count:number;unlock:number;expiry:number;salt:Hex;bearer:Address}
type Review=Awaited<ReturnType<typeof reviewRecipients>>
export async function bindFunding(owner:string,review:Review,plans:Plan[],dir:Directory){
  const {sender,targets}=review
  if(owner!==sender.owner||!same(sender,await resolveWallet(owner,dir)))throw Error('Sender changed')
  // Never reinterpret a missing private recipient as an open community gift.
  if(review.mode==='community'?targets.length!==0||plans.length!==1:
    review.mode!=='private'||!targets.length||plans.length!==targets.length)throw Error('Gift count changed')
  const salts=new Set<string>(),bearers=new Set<string>()
  return Promise.all(plans.map(async(plan,i)=>{
    const target=targets[i]
    if(target&&(plan.count!==1||!same(target,await resolveWallet(target.owner,dir))))throw Error('Recipient changed')
    const bearer=getAddress(plan.bearer)
    if(bearer===zeroAddress||salts.has(plan.salt.toLowerCase())||bearers.has(bearer))throw Error('Invalid gift credentials')
    salts.add(plan.salt.toLowerCase());bearers.add(bearer)
    const id=keccak256(encodeAbiParameters([{type:'address'},{type:'bytes32'}],[sender.address,plan.salt]))
    return Object.freeze({id,sender,target,plan:Object.freeze({...plan,bearer,recipient:target?.address??zeroAddress})})
  }))
}
type Bound=Awaited<ReturnType<typeof bindFunding>>[number]
type Snapshot={sender:Address;remaining:bigint;plan:Omit<Plan,'count'|'unlock'|'expiry'> & {count:bigint;unlock:bigint;expiry:bigint;recipient:Address}}
export async function prepareClaim(owner:string,record:Bound,dir:Directory,chain:{
  escrow:Address;chainId:bigint;now:number;identityKey:string
  gift(id:Hex):Promise<Snapshot>
  used(id:Hex,account:Hex,wallet:Address):Promise<boolean>
}){
  if(!owner||record.sender.owner===owner||record.target&&record.target.owner!==owner)throw Error('Wrong recipient')
  await checkFunding(record,chain)
  return buildClaim(owner,record,dir,chain)
}
type GiftChain=Parameters<typeof prepareClaim>[3]
async function checkFunding(record:Bound,chain:GiftChain){
  if(chain.chainId!==5042n||getAddress(chain.escrow)===zeroAddress)throw Error('Wrong gift network')
  const {id,plan:p}=record
  const actual=await chain.gift(id),q=actual.plan
  if(actual.remaining<=0n||actual.remaining>BigInt(p.count)||getAddress(actual.sender)!==record.sender.address||
    getAddress(q.recipient)!==p.recipient||getAddress(q.bearer)!==p.bearer||
    q.amount!==p.amount||q.count!==BigInt(p.count)||q.unlock!==BigInt(p.unlock)||
    q.expiry!==BigInt(p.expiry)||q.salt.toLowerCase()!==p.salt.toLowerCase())throw Error('Gift does not match funding')
  return actual.remaining
}
export async function prepareRefund(owner:string,record:Bound,dir:Directory,chain:GiftChain){
  if(!owner||record.sender.owner!==owner||!Number.isSafeInteger(chain.now)||chain.now<record.plan.expiry||
     !same(record.sender,await resolveWallet(owner,dir)))throw Error('Refund unavailable')
  const remaining=await checkFunding(record,chain)
  return {chainId:5042,to:chain.escrow,recipient:record.sender.address,units:String(remaining*record.plan.amount),
    data:encodeFunctionData({abi:parseAbi(['function refundExpired(bytes32 id)']),functionName:'refundExpired',args:[record.id]})}
}
async function buildClaim(owner:string,record:Bound,dir:Directory,chain:GiftChain){
  const {id,plan:p}=record
  if(!Number.isSafeInteger(chain.now)||chain.now<p.unlock||chain.now>=p.expiry)throw Error('Outside claim window')
  const wallet=await resolveWallet(owner,dir)
  if(record.target&&!same(record.target,wallet)||wallet.address===record.sender.address)throw Error('Recipient changed')
  const accountId=multiGiftAccountId(chain.identityKey,id,owner)
  if(await chain.used(id,accountId,wallet.address))throw Error('Already claimed')
  return {
    domain:{name:'PocketCashGifts',version:'1',chainId:5042,verifyingContract:chain.escrow},
    types:{Claim:[{name:'giftId',type:'bytes32'},{name:'accountId',type:'bytes32'},{name:'recipient',type:'address'},{name:'deadline',type:'uint64'}]},
    message:{giftId:id,accountId,recipient:wallet.address,deadline:Math.min(chain.now+300,p.expiry)}
  }
}
