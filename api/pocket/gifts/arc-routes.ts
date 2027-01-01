import {submitGift,type GiftRail} from './arc-dispatch.js'
import {isPocketId,normalizePocketId} from '../../../src/pocket/lib/pocketId.js'
import {arcApproval,claimCall} from './arc-approval.js'
import {randomBytes} from 'node:crypto'
import {getAddress, isAddress, verifyTypedData, zeroAddress, type Address, type Hex} from 'viem'
import {previewStockGiftUnlock} from '../../../src/pocket/lib/pocketGiftTime.mjs'
import {reviewRecipients, bindFunding, prepareClaim, prepareRefund, resolveWallet} from './arc-recipient-flow.js'
import {GiftError} from './types.js'
import {arcGiftFee} from '../../../src/pocket/lib/arcGiftSpec.js'
import {arcBurnIntent,estimateArcGift,type GatewayQuote} from './arc-gateway.js'

type Review=Awaited<ReturnType<typeof reviewRecipients>>
type RecordData=Awaited<ReturnType<typeof bindFunding>>[number]
type Claim=Awaited<ReturnType<typeof prepareClaim>>
export type ArcRecord={
  bound:RecordData
  transferSalt:Hex
  gateway:GatewayQuote
  requestId:string
  created:number
  reviewUntil:number
  message:string
  senderHandle?:string
  escrow:Address
}

export type ArcDependencies={
  directory:Parameters<typeof reviewRecipients>[2]
  chain:()=>Promise<Parameters<typeof prepareClaim>[3]>
  escrow:Address
  now:()=>number
  // Persist a request and its owner index atomically. Replays return the original.
  rail?:GiftRail
  store:{
    reserve:(id:Hex,cursor:string)=>Promise<boolean>
    response:(id:Hex,status:number)=>Promise<void>
    track:(id:Hex,transferId:string)=>Promise<void>
    save:(row:ArcRecord)=>Promise<ArcRecord>
    read:(id:Hex)=>Promise<ArcRecord|undefined>
    opened:(id:Hex,owner:string)=>Promise<boolean>
    linkClaim:(id:Hex,wallet:Address,owner:string)=>Promise<void>
    history:(owner:string,escrow:Address,cursor?:{created:number;id:string})=>Promise<Array<ArcRecord & {opened?:boolean;communityClaim?:boolean;status:ArcState;dispatch?:'accepted'|'rejected'|'unknown'}>>
    status:(id:Hex)=>Promise<ArcState>
    find:(sender:string,requestId:string)=>Promise<ArcRecord|undefined>
  }
  // Only a pinned Gateway integration may implement this. Never accept client hook data.
  handler:Address
  estimateRequest?:typeof fetch
  issueChallenge?:Parameters<typeof arcApproval>[5]
  sign:(data:Claim)=>Promise<Hex>
  authority:Address
}
type ArcState='reviewed'|'submitted'|'funded'|'claimed'|'refunded'|'returned'
const fail=():never=>{throw new GiftError(400,'Check the gift details.')}
const unavailable=():never=>{throw new GiftError(409,'This gift is unavailable. Check its status.')}
const salt=():Hex=>'0x'+randomBytes(32).toString('hex') as Hex
const fields={
 'arc-review':['requestId','mode','recipient','units','count','bearer','unlock','message'],
 'arc-refund-wallet':['id','userToken','wallet','attempt','units'],
 'arc-claim-wallet':['id','userToken','wallet','attempt','deadline','signature'],
 'arc-submit':['id','signature','userToken','approval'],'arc-source':[],
 'arc-share':['id'],'arc-match':['id','bearer'],'arc-open-code':['id','signature'],
 'arc-funding':['id'],'arc-refund':['id'],'arc-history':[],'arc-history-page':['cursor'],'arc-open':['id'],'arc-claim':['id'],'arc-authorize':['id','deadline','signature']
}
const principal=(r:ArcRecord)=>r.bound.plan.amount*BigInt(r.bound.plan.count)
function summary(r:ArcRecord){
 const amount=principal(r),fee=arcGiftFee(amount)+BigInt(r.gateway.feeUnits)
 return {id:r.bound.id,recipient:r.bound.target?.address??null,count:r.bound.plan.count,
   units:String(r.bound.plan.amount),feeUnits:String(fee),totalUnits:String(amount+fee),
   unlock:r.bound.plan.unlock,expiry:r.bound.plan.expiry,reviewUntil:r.reviewUntil}
}
function positive(value:string){return /^[1-9][0-9]{0,38}$/.test(value)}
export function createArcGiftRoutes(d:ArcDependencies){
 if(!isAddress(d.escrow)||d.escrow===zeroAddress||!isAddress(d.authority)||d.authority===zeroAddress)throw Error('Unconfigured Arc deployment')
 return async(owner:string,body:Record<string,string>,senderHandle?:string)=>{
   if(!owner)throw new GiftError(401,'Sign in to continue.')
   const action=body.action as keyof typeof fields
   if(!Object.prototype.hasOwnProperty.call(fields,action))return fail()
   const keys=fields[action] as readonly string[]
   if(Object.keys(body).length!==keys.length+1||keys.some(k=>!Object.prototype.hasOwnProperty.call(body,k)||typeof body[k]!=='string'))return fail()
   const now=d.now()
   if(action==='arc-source'){
     if(!d.rail)return unavailable()
     const sender=await resolveWallet(owner,d.directory)
     return {address:sender.address,handler:d.handler,units:String(await d.rail.available(sender.address))}
   }
   if(action==='arc-history'||action==='arc-history-page'){
     const parts=action==='arc-history-page'?/^(\d{1,10}):(0x[0-9a-f]{64})$/.exec(body.cursor):null
     if(action==='arc-history-page'&&!parts)return fail()
     const page=await d.store.history(owner,d.escrow,parts?{created:Number(parts[1]),id:parts[2]}:undefined)
     const rows=page.slice(0,50),last=rows[rows.length-1]
     const items=await Promise.all(rows.filter(r=>r.escrow===d.escrow&&
       (r.bound.sender.owner===owner||r.bound.target?.owner===owner||r.communityClaim===true)).map(async r=>{
       const status=r.status
       if(r.bound.sender.owner===owner)return {...summary(r),direction:'sent',status,opened:r.opened===true,dispatch:r.dispatch}
       if(!['funded','claimed'].includes(status))return null
       // Only a confirmed claim reveals the individual payout in history.
       return {id:r.bound.id,direction:'received',status,opened:status==='claimed'||r.opened===true,
         ...(status==='claimed'?{units:String(r.bound.plan.amount),senderHandle:r.senderHandle}:{}),unlock:r.bound.plan.unlock,expiry:r.bound.plan.expiry}
     }))
     return {items:items.filter(Boolean),next:page.length>50&&last?last.created+':'+last.bound.id:undefined}
   }
   if(action==='arc-review'){
     const {mode,recipient,units,count,bearer,requestId,message,unlock}=body
     if(!/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)||!positive(units)||BigInt(units)>=2n**128n||
        !positive(count)||Number(count)>1000||!isAddress(bearer)||bearer===zeroAddress||
        !/^(0|[1-9]\d{0,9})$/.test(unlock)||message.length>140||
        (mode!=='private'&&mode!=='community')||
        (mode==='private'?count!=='1'||!recipient||recipient.length>21:recipient!==''))return fail()
     const when=Number(unlock)
     if(when&&(when<=now+300||when>previewStockGiftUnlock(now,12)))return fail()
     const review=await reviewRecipients(owner,mode==='private'?[recipient]:[],d.directory,mode)
     const [bound]=await bindFunding(owner,review,[{amount:BigInt(units),count:Number(count),bearer:getAddress(bearer),
       salt:salt(),unlock:when,expiry:(when||now)+30*86400}],d.directory)
     let row=await d.store.find(owner,requestId)
     if(!row){
       const transferSalt=salt()
       const gateway=await estimateArcGift({bound,transferSalt},d.handler,d.estimateRequest)
       row=await d.store.save({bound,requestId,message,senderHandle:isPocketId(senderHandle)?normalizePocketId(senderHandle):undefined,created:now,reviewUntil:now+120,transferSalt,gateway,escrow:d.escrow})
     }
     if(row.reviewUntil<=d.now()||await d.store.status(row.bound.id)!=='reviewed')return unavailable()
     const saved=row.bound
     if(row.escrow!==d.escrow||saved.sender.owner!==owner||saved.target?.owner!==bound.target?.owner||
        saved.plan.recipient!==bound.plan.recipient||saved.sender.address!==bound.sender.address||
        saved.plan.bearer!==bound.plan.bearer||saved.plan.amount!==bound.plan.amount||
        saved.plan.count!==bound.plan.count||saved.plan.unlock!==when||row.message!==message)return unavailable()
     return {review:{...summary(row),salt:saved.plan.salt,transferSalt:row.transferSalt,
       transferHash:row.gateway.hash,height:row.gateway.height,created:row.created}}
   }
   if(!/^0x[a-f0-9]{64}$/.test(body.id))return fail()
   const row=await d.store.read(body.id as Hex)
   if(!row||row.escrow!==d.escrow||row.bound.id!==body.id)return unavailable()
   const {bound}=row
   if(action==='arc-share'||action==='arc-match'){
     const {sender,target,plan}=bound
     const outgoing=action==='arc-share'
     if((outgoing?owner!==sender.owner:owner===sender.owner||target&&target.owner!==owner||body.bearer!==plan.bearer)||
        now>=plan.expiry||await d.store.status(bound.id)!=='funded')return unavailable()
     const linked=await resolveWallet(owner,d.directory)
     const expected=outgoing?sender:target
     if(expected?(linked.address!==expected.address||linked.walletId!==expected.walletId):linked.address===sender.address)return unavailable()
     return {id:bound.id,escrow:d.escrow,bearer:plan.bearer,unlock:plan.unlock,expiry:plan.expiry,community:!target}
   }
   if(action==='arc-funding'||action==='arc-submit'){
     if(owner!==bound.sender.owner)return unavailable()
     const state=await d.store.status(bound.id)
     if(action==='arc-submit'&&state!=='reviewed')return {id:bound.id,state}
     if(row.reviewUntil<=now||state!=='reviewed')return unavailable()
     const review:Review={sender:bound.sender,mode:bound.target?'private':'community',targets:bound.target?[bound.target]:[]}
     const [verified]=await bindFunding(owner,review,[bound.plan],d.directory)
     if(verified.id!==bound.id||verified.plan.recipient!==bound.plan.recipient)return unavailable()
     if(action==='arc-submit')return d.rail?submitGift(row,body,d,d.rail):unavailable()
     return {funding:arcBurnIntent(row,d.handler)}
   }
   if(action==='arc-refund'||action==='arc-refund-wallet'){
     if(owner!==bound.sender.owner||await d.store.status(bound.id)!=='funded')return unavailable()
     const chain=await d.chain()
     if(chain.escrow!==d.escrow||chain.now<bound.plan.expiry)return unavailable()
     const refund=await prepareRefund(owner,bound,d.directory,chain)
     if(action==='arc-refund')return {refund}
     if(refund.units!==body.units)return unavailable()
     return arcApproval(bound.sender,body,d.escrow,'refund',refund.data,d.issueChallenge)
   }
   if(owner===bound.sender.owner||bound.target&&bound.target.owner!==owner||await d.store.status(bound.id)!=='funded')return unavailable()
   const chain=await d.chain()
   if(chain.escrow!==d.escrow)return unavailable()
   const claim=await prepareClaim(owner,bound,d.directory,chain)
   if(action==='arc-open'){
     if(!bound.target)return unavailable()
     await d.store.opened(bound.id,owner)
     return {units:String(bound.plan.amount),message:row.message}
   }
   if(action==='arc-open-code'){
     if(bound.target||!/^0x[0-9a-fA-F]{130}$/.test(body.signature)||
        !await verifyTypedData({domain:claim.domain,types:{OpenGift:[{name:'giftId',type:'bytes32'}]},
          primaryType:'OpenGift',message:{giftId:bound.id},address:bound.plan.bearer,signature:body.signature as Hex}))return unavailable()
     return {units:String(bound.plan.amount),message:row.message}
   }
   if(action==='arc-claim')return {claim,...(bound.target?{message:row.message}:{})}
   if(!/^\d{1,10}$/.test(body.deadline)||!/^0x[\da-fA-F]{130}$/.test(body.signature))return fail()
   const deadline=Number(body.deadline)
   if(deadline<=chain.now||deadline>claim.message.deadline)return unavailable()
   claim.message.deadline=deadline
   if(!await verifyTypedData({...claim,primaryType:'Claim',address:bound.plan.bearer,signature:body.signature as Hex}))return unavailable()
   const signature=await d.sign(claim)
   if(!await verifyTypedData({...claim,primaryType:'Claim',address:d.authority,signature}))return unavailable()
   if(!bound.target)await d.store.linkClaim(bound.id,claim.message.recipient,owner)
   if(action==='arc-claim-wallet'){
     const wallet=await resolveWallet(owner,d.directory)
     if(wallet.address!==claim.message.recipient)return unavailable()
     return arcApproval(wallet,body,d.escrow,'claim',claimCall(claim,body.signature as Hex,signature),d.issueChallenge)
   }
   return {claim,signature,message:row.message}
 }
}
