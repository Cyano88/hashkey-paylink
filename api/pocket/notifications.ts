import type {Request,Response} from 'express'
import {verifiedPrivyUser,type VerifiedLinkUser} from '../privy-circle-link.js'
import {subaccounts} from '../marketplace/subaccounts.js'
import {readInboxState,type PocketNotice,markPocketNoticesRead} from './notification-store.js'
import {isPocketInboxNotice} from '../../src/pocket/lib/pocketInboxPolicy.js'
// Bell reads never scan wallets or copy transaction history. Legacy money notices are excluded.
type Dependencies={
 verifyUser:typeof verifiedPrivyUser
 read:(owner:string)=>Promise<PocketNotice[]|Awaited<ReturnType<typeof readInboxState>>>
 markRead:typeof markPocketNoticesRead
 invitations?:typeof subaccounts.invitations
}
const invitations=(user:VerifiedLinkUser)=>process.env.MARKETPLACE_INSTRUCTIONS_ENABLED==='true'?subaccounts.invitations(user):Promise.resolve([])
export function createPocketNotificationsHandler(deps:Dependencies={verifyUser:verifiedPrivyUser,read:readInboxState,markRead:markPocketNoticesRead,invitations}) {
return async function handler(req:Request,res:Response){
 res.setHeader('Cache-Control','private, no-store')
 if(req.method!=='GET'&&req.method!=='POST')return res.status(405).json({ok:false})
 try{
  const user=await deps.verifyUser(req),{userId}=user
  if(req.method==='POST'){
   if(req.body?.action!=='mark-read'||!Array.isArray(req.body.ids)||req.body.ids.length>200||!req.body.ids.every((id:unknown)=>typeof id==='string'&&id.length<1000))return res.status(400).json({ok:false})
   await deps.markRead(userId,req.body.ids)
  }
  const [state,rows]=await Promise.all([deps.read(userId),deps.invitations?.(user).catch(()=>[])??[]])
  const {items,sellerReads={}}=Array.isArray(state)?{items:state,sellerReads:{} as Record<string,number>}:state
  const pending=rows.map(a=>{
   const id='seller:'+a.sellerId
   return {id,eventId:id,category:'seller-invitation' as const,title:'Seller invitation',
    body:a.projectName+' invited you to join as a seller.',path:'/notifications',invitation:a,
    createdAt:a.createdAt,updatedAt:a.createdAt,occurredAt:a.createdAt,readAt:sellerReads[id]}
  })
  const notices=[...pending,...items.filter(n=>n.category!=='seller-invitation'&&isPocketInboxNotice(n))]
   .sort((a,b)=>b.updatedAt-a.updatedAt).slice(0,200)
  return res.json({ok:true,notices,unreadCount:notices.filter(n=>!n.readAt).length})
 }catch(e){const status=(e as {status?:number}).status;return res.status(status===401||status===403?status:503).json({ok:false,error:{message:'Notifications could not refresh.'}})}
}

}
export default createPocketNotificationsHandler()
