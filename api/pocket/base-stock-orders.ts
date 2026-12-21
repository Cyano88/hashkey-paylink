import {filledShares} from './base-stock-display.js'
import {directStockReview} from './base-stock-assets.js'
import {stockDisplay} from './base-stock-display.js'
import {correlateStockChallenge} from './base-stock-reconciliation.js'
import type {Request,Response} from 'express'
import {randomUUID} from 'node:crypto'
import {findCirclePocketAction,stockEvent,readStockReview,type StockReview} from '../circle-pocket-action-journal.js'
import {verifiedPrivyUser} from '../local-currency-profile.js'
import {reviewBaseStock} from './base-stock-cash.js'

type Order=Parameters<typeof reviewBaseStock>[1]
type Eligible=Parameters<typeof reviewBaseStock>[3]['eligible']
type Session={owner:string;userToken:string;challengeId?:string;signature?:string}
type Step=(saved:StockReview,session:Session,services:{eligible:Eligible;reserve:(binding:Record<string,unknown>,stage:'permit'|'execution')=>Promise<boolean>})=>Promise<{state:string;challengeId?:string}>
export type Controls={
 eligible:Eligible
 correlate?:typeof correlateStockChallenge
 step:Step
 authorize:(owner:string,order:StockReview,req:Request)=>Promise<boolean>
 funded:(order:StockReview)=>Promise<boolean>
 find?:typeof findCirclePocketAction
 read?:typeof readStockReview
 event?:typeof stockEvent
 verify?:typeof verifiedPrivyUser
 review?:typeof reviewBaseStock
}
type Result=Extract<Awaited<ReturnType<typeof reviewBaseStock>>,{state:'preview'}>
export function stockOrders(controls:Controls){
 const event=controls.event??stockEvent,read=controls.read??readStockReview
 const verify=controls.verify??verifiedPrivyUser
 async function prepare(owner:string,order:Order,token:string){
   let walletId='',review:unknown,expected:StockReview['expected']|undefined
   const result=await (controls.review??reviewBaseStock)(owner,order,token,{
     eligible:controls.eligible,onWallet:id=>{walletId=id},retain:(q,input)=>{review=q;expected=input}
   })
   const save=async(r:Result)=>{
     if(r!==result||!walletId||!review||!expected||r.quotedFeeUsdcUnits===null)throw Error('Incomplete review')
     const orderId=randomUUID(),expiresAt=Math.min(Date.now()+60000,Number(r.permitDeadlineSeconds)*1000)
     if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())throw Error('Expired review')
     const saved:StockReview={owner,orderId,expiresAt,operationKey:randomUUID(),walletId,review,expected,
       symbol:r.symbol,inputUnits:r.inputUnits,side:r.side,platformFeeUsdcUnits:r.platformFeeUsdcUnits,
       quotedFeeUsdcUnits:r.quotedFeeUsdcUnits,stage:'review',
       display:{expectedOutputUnits:r.expectedOutputUnits,minimumOutputUnits:r.minimumOutputUnits,
         quotedFeeUsdcUnits:r.quotedFeeUsdcUnits,
         ...(r.saleShareUnits?{shareUnits:r.saleShareUnits}:{maxDebitUnits:r.inputUnits})}}
     if(!await event(owner,orderId,{kind:'save',review:saved}))throw Error('Review unavailable')
     return {orderId,expiresAt}
   }
   return {result,save}
 }
 async function handle(req:Request,res:Response){
   res.setHeader('Cache-Control','private, no-store')
   try{
    const {userId:owner}=await verify(req)
    if(!owner)return res.status(401).json({state:'sign-in'})
    const body=req.body,action=body?.action,id=body?.orderId
    const keys=['action','orderId',...(action==='confirm'||action==='check'?['userToken']:action==='signed'?['userToken','challengeId','signature']:[])]
    if(!['confirm','signed','status','cancel','check'].includes(action)||typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||
      Object.keys(body).some(k=>!keys.includes(k)))return res.status(400).json({state:'invalid'})
    const saved=await read(owner,id)
    if(!saved&&(action==='status'||action==='check')){
      const key='base-stock:'+id
      const row=await (controls.find??findCirclePocketAction)(owner,key,'wallet.base-stock')
      if(row?.ownerId===owner&&row.action==='wallet.base-stock'&&row.idempotencyKey===key){
        const state=row.status==='not_submitted'?'not-submitted':
          ['submitted','completed','failed'].includes(row.status)?row.status:'pending'
        const m=stockDisplay(row)
        if(m?.network==='base'&&/^[1-9]\d{0,35}$/.test(m.filledStockUnits)&&['buy','sell'].includes(m.side)&&
           /^[1-9]\d{0,35}$/.test(m.settledUsdcUnits)&&/^(0|[1-9]\d{0,35})$/.test(m.platformFeeUsdcUnits)&&
           /^0x[0-9a-f]{64}$/i.test(m.txHash)&&/^\d{13}$/.test(m.settledAt)){
          return res.json({orderId:id,state,...(state==='submitted'?{execution:'filled'}:{}),receipt:{...(filledShares(m)?{filledShareUnits:filledShares(m)}:{}),side:m.side,symbol:m.symbol,filledStockUnits:m.filledStockUnits,settledUsdcUnits:m.settledUsdcUnits,
            platformFeeUsdcUnits:m.platformFeeUsdcUnits,txHash:m.txHash,settledAt:m.settledAt}})
        }
        return res.json({orderId:id,state})
      }
    }
    if(!saved||saved.owner!==owner||saved.orderId!==id)return res.status(404).json({state:'unavailable'})
    const locked=['issuing-execution','trade-approval'].includes(saved.stage)
    if(action==='cancel'){
      const cancelled=await event(owner,id,{kind:'cancel'})
      return res.json({state:cancelled?'cancelled':'pending'})
    }
    if(action==='check'||(saved.stage==='trade-approval'&&action==='confirm')){
      if(!saved.executionChallengeId||typeof body.userToken!=='string'||!body.userToken.trim()||body.userToken.length>8000)
        return res.status(400).json({state:'invalid'})
      const proof=await (controls.correlate??correlateStockChallenge)(saved,body.userToken)
      if(proof.state==='submitted'||proof.state==='not-submitted'||proof.state==='failed'){
        const committed=await event(owner,id,{kind:'correlate',proof,challengeId:saved.executionChallengeId})
        return res.json({state:committed?proof.state:'pending'})
      }
      if(proof.state!=='awaiting'||action==='check')return res.json({state:proof.state})
    }
    if(saved.expiresAt<=Date.now()&&!(action==='status'&&saved.stage==='trade-approval'))return res.json({state:locked?'pending':'expired'})
    if(action!=='status'&&!await controls.eligible(owner,saved.symbol,saved.side))return res.status(403).json({state:'unavailable'})
    if(action==='status'){
      if(saved.stage==='issuing-execution'||saved.stage==='issuing-permit')return res.json({state:'pending'})
      return res.json({state:saved.stage,orderId:id,symbol:saved.symbol,side:saved.side,inputUnits:saved.inputUnits,
        expiresAt:saved.expiresAt,...saved.display})
    }
    if(action==='confirm'&&(typeof body.userToken!=='string'||!body.userToken.trim()||body.userToken.length>8000))
      return res.status(400).json({state:'invalid'})
    if(action==='confirm'&&!await controls.authorize(owner,structuredClone(saved),req))return res.status(403).json({state:'unavailable'})
    if(saved.stage==='trade-approval'&&action!=='confirm')return res.json({state:'pending'})
    if(saved.stage==='trade-approval')return res.json({state:'trade-approval',challengeId:saved.executionChallengeId})
    if(locked||saved.stage==='issuing-permit')return res.json({state:'pending'})
    if(saved.stage==='permit-approval'&&action!=='signed')return res.json({state:'permit-approval',challengeId:saved.permitChallengeId})
    if(typeof body.userToken!=='string'||!body.userToken.trim()||body.userToken.length>8000)return res.status(400).json({state:'invalid'})
    const session:Session={owner,userToken:body.userToken}
    if(action==='signed'){
      if(saved.stage!=='permit-approval'||body.challengeId!==saved.permitChallengeId||
         typeof body.signature!=='string'||!/^0x(?:[0-9a-f]{2}){1,8192}$/i.test(body.signature))return res.status(409).json({state:'unavailable'})
      session.signature=body.signature
      session.challengeId=body.challengeId
    }
    const direct=directStockReview(saved.symbol,saved.side,saved.review)
    if(saved.side==='buy'&&!direct&&!await controls.funded(structuredClone(saved)))return res.json({state:'funding-required'})
    if(direct&&(action!=='confirm'||saved.stage!=='review'))return res.status(409).json({state:'unavailable'})
    const result=await controls.step(saved,session,{eligible:controls.eligible,reserve:async(binding,stage)=>{
      if(binding.owner!==owner||binding.orderId!==id||binding.operationKey!==saved.operationKey||
        stage!==(direct||action==='signed'?'execution':'permit'))return false
      return event(owner,id,{kind:stage})
    }})
    if(result.state==='insufficient-stock'||result.state==='funding-required')return res.json({state:result.state})
    const kind=!direct&&action==='confirm'?'permit-approval':'trade-approval'
    if(kind!==result.state||!result.challengeId||!await event(owner,id,{kind,challengeId:result.challengeId}))
      return res.json({state:'pending'})
    return res.json({state:kind,challengeId:result.challengeId})
   }catch{return res.status(503).json({state:'unavailable'})}
 }
 return {prepare,handle}
}
