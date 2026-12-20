// Mount only behind the stock location guard and strict limiter.
export function purchaseHandler(api,verify){
 return async(req,res)=>{
  res.setHeader('Cache-Control','private, no-store')
  try{
   const {userId}=await verify(req)
   if(!userId)return res.status(401).json({state:'sign-in'})
   const body=req.body
   const invalid=()=>res.status(400).json({state:'invalid'})
   if(!body||typeof body!=='object'||Array.isArray(body))return invalid()
   const {action,orderId,signature,userToken,inputUnits,symbol}=body
   const exact=keys=>Object.keys(body).length===keys.length&&keys.every(k=>typeof body[k]==='string')
   if(action==='review'){
    if(!exact(['action','symbol','inputUnits'])||symbol!=='NVDAc'||!/^[1-9][0-9]{0,14}$/.test(inputUnits))return invalid()
    return res.json(await api.prepare(userId,symbol,inputUnits))
   }
   if(typeof orderId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(orderId))return invalid()
   if(action==='status'&&exact(['action','orderId']))return res.json(await api.correlate(userId,orderId))
   if(action!=='confirm'||!exact(['action','orderId','signature','userToken'])||
     !/^0x(?:[a-f0-9]{2}){1,8192}$/i.test(signature)||!userToken.trim()||userToken.length>8000)return invalid()
   const approval=req.get('x-pocket-payment-approval')
   if(!approval||approval.length>8000)return res.status(403).json({state:'approval-required'})
   return res.json(await api.confirm(userId,orderId,{signature,userToken,approval}))
  }catch{return res.status(503).json({state:'unavailable'})}
 }
}
