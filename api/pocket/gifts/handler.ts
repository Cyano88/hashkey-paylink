import type {baseStockCodeRoutes} from './base-stock-code-routes.js'
import {scheduledStockGifts} from './base-stock-mobile.js'
import type {Request,Response} from 'express'
import {GiftError,type GiftIdentity} from './types.js'
import type {createGiftService} from './service.js'
import type {createGiftCodeService} from './codes.js'
type Service=ReturnType<typeof createGiftService>
export function createGiftHandler(deps:{arcGifts?:ReturnType<typeof import('./arc-routes.js').createArcGiftRoutes>;stockCodes?:ReturnType<typeof baseStockCodeRoutes>;stockHistory?(owner:string):Promise<unknown[]>;service:Service;codes?:ReturnType<typeof createGiftCodeService>;identity(req:Request):Promise<GiftIdentity>}){
 return async(req:Request,res:Response)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer')
  try{
   if(req.method==='GET'){
    if(req.query.action==='base-stock-ready')return res.json({ok:true,ready:!!scheduledStockGifts()?.claim&&!!deps.stockCodes})
    if(req.query.action==='base-stock-inbox'){
     const identity=await deps.identity(req),mobile=scheduledStockGifts()
     if(!mobile)throw new GiftError(503,'Gift inbox unavailable.')
     return res.json({ok:true,gifts:await mobile.inbox(identity.userId)})
    }
    if(req.query.action==='base-stock-status'){
     const identity=await deps.identity(req),mobile=scheduledStockGifts()
     if(!mobile||typeof req.query.id!=='string')throw new GiftError(503,'Gift status unavailable.')
     return res.json({ok:true,status:await mobile.status(identity.userId,req.query.id)})
    }
    if(req.query.action==='stock-history'){const identity=await deps.identity(req);return res.json({ok:true,rows:await deps.stockHistory?.(identity.userId)||[]})}
    if(req.query.action==='arc-status')return res.json({ok:true,ready:!!deps.arcGifts})
    if(req.query.action==='config'){const identity=req.headers?.authorization?await deps.identity(req):undefined;return res.json({ok:true,...deps.service.configuration(identity)})}
    if(typeof req.query.id!=='string')throw new GiftError(400,'Choose a gift.')
    return res.json({ok:true,gift:await deps.service.view(req.query.id)})
   }
   if(req.method!=='POST')return res.status(405).json({ok:false,error:{message:'Method not allowed.'}})
   const identity=await deps.identity(req),body=req.body
   if(!body||typeof body!=='object'||Array.isArray(body))throw new GiftError(400,'Invalid gift request.')
   if(typeof body.action==='string'&&body.action.startsWith('arc-')){
    if(!identity.userId)throw new GiftError(401,'Sign in to continue.')
    if(!deps.arcGifts)throw new GiftError(404,'Cash gifting is unavailable.')
    res.setHeader('Cache-Control','private, no-store')
    return res.json({ok:true,result:await deps.arcGifts(identity.userId,body,identity.handle)})
   }
   const allowed:Record<string,string[]>={'return-stock-code':['id','userToken'],'stock-code-history':[],'stock-code-progress':['id'],'open-stock-code':['code'],'review-stock-codes':['id','order'],'fund-stock-codes':['id','userToken'],'stock-code-status':['id'],'issue-stock-code':['id'],'resolve-stock-code':['code'],'authorize-stock-code':['code','userToken'],'claim-base-stock':['id','userToken'],'recover-base-stock':['id'],'open-base-stock':['id'],'review-base-stock':['message','symbol','shares','recipient','unlockAt'],'authorize-base-stock':['id','userToken'],'issue-code':['id','secret'],'resolve-code':['code'],'recover-funding':['id','userToken'],'discard-draft':['id'],'owner-status':['id'],create:['requestId','network','amount','claimSigner','expiresAt','message','claims','token'],'claim-status':['id','transactionHash'],'prepare-claim':['id'],'authorize-funding':['id','userToken'],'authorize-claim':['id','userToken','signature','deadline'],'authorize-refund':['id','userToken']}
   if(typeof body.action!=='string'||!Object.prototype.hasOwnProperty.call(allowed,body.action)||Object.keys(body).some(key=>key!=='action'&&!allowed[body.action].includes(key))||Object.values(body).some(value=>typeof value!=='string'))throw new GiftError(400,'Invalid gift request.')
   if(['return-stock-code','stock-code-history','open-stock-code','stock-code-progress','review-stock-codes','fund-stock-codes','stock-code-status','issue-stock-code','resolve-stock-code','authorize-stock-code'].includes(body.action)){
    if(!identity.userId)throw new GiftError(401,'Sign in to continue.')
    const stock=deps.stockCodes
    if(!stock)throw new GiftError(503,'Stock codes are unavailable.')
    const ip=req.ip||req.socket?.remoteAddress||'unknown'
    if(body.action==='stock-code-history'){
     res.setHeader('Cache-Control','private, no-store')
     return res.json({ok:true,self:identity.handle||'',...await stock.history(identity.userId,ip)})
    }
    if(body.action==='return-stock-code'){
     return res.json({ok:true,approval:await stock.returnShares(identity.userId,body.id,body.userToken,String(req.headers?.['x-pocket-payment-approval']||''))})
    }
    if(body.action==='stock-code-progress'){
     if(!stock.progress||!body.id)throw new GiftError(400,'Choose a gift.')
     return res.json({ok:true,...await stock.progress(identity.userId,body.id)})
    }
    if(body.action==='review-stock-codes'){
     if(!stock.review)throw new GiftError(503,'Stock gifts are unavailable.')
     if(!body.id||!body.order||body.order.length>24000)throw new GiftError(400,'Check your gift details.')
     let order
     try{order=JSON.parse(body.order)}catch{throw new GiftError(400,'Check your gift details.')}
     return res.json({ok:true,review:await stock.review(identity.userId,order,body.id)})
    }
    if(body.action==='stock-code-status'){
     if(!stock.status)throw new GiftError(503,'Stock gifts are unavailable.')
     res.setHeader('Cache-Control','private, no-store')
     return res.json({ok:true,...await stock.recoverBatch(identity.userId,ip,body.id)})
    }
    if(body.action==='fund-stock-codes'){
     return res.json({ok:true,approval:await stock.fund(identity.userId,body.id,body.userToken,String(req.headers?.['x-pocket-payment-approval']||''))})
    }
    if(body.action==='issue-stock-code'){
     if(!body.id)throw new GiftError(400,'Choose a gift.')
     return res.json({ok:true,...await stock.issue(identity.userId,ip,body.id)})
    }
    if(!body.code||body.code.length>512)throw new GiftError(400,'Check your gift code.')
    if(body.action==='open-stock-code'){
     await stock.open(identity.userId,ip,body.code)
     return res.json({ok:true})
    }
    if(body.action==='resolve-stock-code')return res.json({ok:true,gift:await stock.resolve(identity.userId,ip,body.code)})
    const approval=await stock.authorize(identity.userId,ip,body.code,body.userToken,String(req.headers?.['x-pocket-payment-approval']||''))
    return res.json({ok:true,approval})
   }
   if(body.action==='issue-code'||body.action==='resolve-code'){
    if(!deps.codes)throw new GiftError(503,'Gift codes are temporarily unavailable. Use the gift link.')
    const ip=req.ip||req.socket?.remoteAddress||'unknown'
    return res.json({ok:true,...await(body.action==='issue-code'?deps.codes.issue(identity,ip,body.id,body.secret):deps.codes.resolve(identity,ip,body.code))})
   }
   if(body.action==='recover-base-stock'){
    const mobile=scheduledStockGifts()
    if(!mobile)throw new GiftError(503,'Gift status unavailable.')
    return res.json({ok:true,status:await mobile.recover(identity.userId,body.id)})
   }
   if(body.action==='open-base-stock'){
    const mobile=scheduledStockGifts()
    if(!mobile)throw new GiftError(503,'Gift inbox unavailable.')
    if(!body.id)throw new GiftError(400,'Choose a gift.')
    return res.json({ok:true,gifts:await mobile.inbox(identity.userId,body.id)})
   }
   if(body.action==='review-base-stock'){
    const mobile=scheduledStockGifts()
    if(!mobile)throw new GiftError(503,'Scheduled stock gifts are unavailable.')
    const {message,symbol,shares,recipient,unlockAt}=body
    const review=await mobile.review(identity.userId,{message,symbol,shares,recipient,unlockAt})
    return res.json({ok:true,review})
   }
   if(body.action==='create')return res.json({ok:true,...await deps.service.create(identity,body)})
   if(typeof body.id!=='string')throw new GiftError(400,'Choose a gift.')
   if(body.action==='discard-draft')return res.json({ok:true,...await deps.service.discardDraft(identity,body.id)})
   if(body.action==='owner-status')return res.json({ok:true,...await deps.service.ownerStatus(identity,body.id)})
   if(body.action==='claim-status')return res.json({ok:true,...await deps.service.claimStatus(identity,body.id,body.transactionHash)})
   if(body.action==='prepare-claim')return res.json({ok:true,claim:await deps.service.claimDetails(identity,body.id)})
   if(!body.userToken||body.userToken.length>8000)throw new GiftError(401,'Reconnect your Pocket wallet.')
   if(body.action==='claim-base-stock'){
    const mobile=scheduledStockGifts()
    if(!mobile?.claim)throw new GiftError(503,'Stock claims are unavailable.')
    const approval=await mobile.claim(identity.userId,body.id,body.userToken,String(req.headers?.['x-pocket-payment-approval']||''))
    return res.json({ok:true,approval})
   }
   if(body.action==='authorize-base-stock'){
    const mobile=scheduledStockGifts()
    if(mobile){
     const approval=await mobile.authorize(identity.userId,body.id,body.userToken,String(req.headers?.['x-pocket-payment-approval']||''))
     return res.json({ok:true,approval})
    }
    throw new GiftError(503,'Scheduled stock gifts are unavailable.')
   }
   if(body.action==='recover-funding')return res.json({ok:true,...await deps.service.recoverFunding(identity,body.id,body.userToken)})
   const kind=body.action==='authorize-funding'?'funding':body.action==='authorize-refund'?'refund':'claim'
   const result=await deps.service.authorize(identity,body.id,kind,body.userToken,kind==='claim'?{signature:body.signature,deadline:body.deadline}:undefined)
   // No account IDs or linked wallet IDs. Stock execution carries only the bound public signing payload.
   return res.json({ok:true,gift:result.gift,approval:{id:result.approval.id,phase:result.approval.phase,challengeId:result.approval.challengeId,transactionId:result.approval.transactionId,...(result.approval.execution?{execution:result.approval.execution}:{})}})
  }catch(reason){const status=reason instanceof GiftError?reason.status:Number((reason as {status?:number})?.status);const safeStatus=[400,401,403,404,409,429].includes(status)?status:503;return res.status(safeStatus).json({ok:false,error:{message:reason instanceof GiftError?reason.message:safeStatus===401?'Sign in to continue.':'Gift service is temporarily unavailable. Try again shortly.'}})}
 }
}
