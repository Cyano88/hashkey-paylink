import {stockOrders,type Controls} from './base-stock-orders.js'
import type {Request,Response} from 'express'
import {verifiedPrivyUser} from '../local-currency-profile.js'
import {reviewBaseStock} from './base-stock-cash.js'

type Order={symbol:string;side:'sell'|'buy';inputUnits:string;protectUnits?:string}
type Check=(owner:string,symbol:string,side:'buy'|'sell')=>Promise<boolean>
type Read=(owner:string,order:Order,token:string,dependencies:{eligible:Check})=>ReturnType<typeof reviewBaseStock>

function createPreview(side:Order["side"],eligible:Check,verify=verifiedPrivyUser,read:Read=reviewBaseStock,orders?:ReturnType<typeof stockOrders>){
  return async(req:Request,res:Response)=>{
    res.setHeader('Cache-Control','private, no-store')
    try{
      const {userId}=await verify(req)
      const body=req.body
      if(!userId)return res.status(401).json({state:'sign-in'})
      if(!body||typeof body.symbol!=='string'||body.symbol.length>32||
          typeof body.inputUnits!=='string'||!/^[1-9]\d{0,17}$/.test(body.inputUnits)||
          typeof body.userToken!=='string'||!body.userToken.trim()||body.userToken.length>8000||
          (body.protectUnits!==undefined&&(typeof body.protectUnits!=='string'||!/^[1-9]\d{0,35}$/.test(body.protectUnits)))||
          Object.keys(body).some(key=>!['symbol','inputUnits','userToken','protectUnits'].includes(key)))
        return res.status(400).json({state:'invalid'})
      const order:Order={symbol:body.symbol,side,inputUnits:body.inputUnits,...(body.protectUnits?{protectUnits:body.protectUnits}:{})}
      const prepared=await orders?.prepare(userId,order,body.userToken)
      const result=prepared?.result??await read(userId,order,body.userToken,{eligible})
      if(result.state==='smaller-sale-available'){
        return res.json({state:result.state,symbol:order.symbol,inputUnits:order.inputUnits,
          suggestedInputUnits:result.suggestedInputUnits,suggestedShareUnits:result.suggestedShareUnits,executable:false})
      }
      if(result.state==='insufficient-usdc')return res.json({state:result.state,shortfallUnits:result.shortfallUnits,executable:false})
      if(result.state!=='preview')return res.json({state:result.state,executable:false})
      if(result.reviewedEnvelope!==true||result.signatureVerified!==false||result.executable!==false||
         result.side!==side||result.symbol!==order.symbol||result.inputUnits!==order.inputUnits||
         result.approvalUnits!==result.swapInputUnits||result.quotedFeeUsdcUnits===null)
        return res.status(503).json({state:'unavailable'})
      if(result.simulationIncomplete||(side==='buy'?result.output!=='stock':!result.saleShareUnits||result.output!=='base-usdc'))
        return res.status(503).json({state:'unavailable'})
      return res.json({...await prepared?.save(result),state:'preview',symbol:order.symbol,inputUnits:order.inputUnits,executable:false,
        ...(side==="buy"?{maxDebitUnits:order.inputUnits}:{shareUnits:result.saleShareUnits}),quotedFeeUsdcUnits:result.quotedFeeUsdcUnits,expectedOutputUnits:result.expectedOutputUnits,
        minimumOutputUnits:result.minimumOutputUnits})
    }catch(e){
      const status=(e as {status?:number})?.status
      return res.status(status===401||status===403?status:503).json({state:'unavailable'})
    }
  }
}

export const createSalePreview=createPreview.bind(null,'sell')

export const createBuyPreview=createPreview.bind(null,'buy')
