import {marketBalance} from './polymarket-balance.js'
import type { Request, Response } from 'express'
import { getAddress, isAddress, zeroAddress, type Address } from 'viem'
import { claimCirclePocketAction, findCirclePocketAction, recordCirclePocketAction } from '../circle-pocket-action-journal.js'
import { consumePocketPaymentApproval } from './payment-security.js'
import { deriveMarketWallet, marketIdentity } from './polymarket-cash.js'

const factory = '0x00000000000Fb5C9ADea0298D729A0CB3823Cc07'
const relay = 'https://relayer-v2.polymarket.com'
const action = 'polymarket.deposit-wallet'
const validId = (id:unknown): id is string => typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const address = (a:unknown):Address => {
  if(typeof a!=='string'||!isAddress(a)||a===zeroAddress)throw Error('Invalid wallet')
  return getAddress(a)
}

async function json(url:string,opts:RequestInit={}) {
  const r=await fetch(url,{...opts,signal:AbortSignal.timeout(8000),redirect:'error',cache:'no-store'})
  if(!r.ok)throw Error('Polymarket unavailable')
  return r.json()
}

async function prepare(owner:Address) {
  const key=process.env.POLYMARKET_BUILDER_API_KEY?.trim()
  const secret=process.env.POLYMARKET_BUILDER_SECRET?.trim()
  const passphrase=(process.env.POLYMARKET_BUILDER_PASS_PHRASE||process.env.POLYMARKET_BUILDER_PASSPHRASE)?.trim()
  if(!key||!secret||!passphrase)throw Error('Builder unavailable')
  const {BuilderConfig}=await import('@polymarket/builder-signing-sdk')
  const config=new BuilderConfig({localBuilderCreds:{key,secret,passphrase}})
  const body=JSON.stringify({type:'WALLET-CREATE',from:owner,to:factory,metadata:'Deploy Deposit Wallet'})
  return async()=>{
    const headers=await config.generateBuilderHeaders('POST','/submit',body)
    if(!headers?.POLY_BUILDER_SIGNATURE)throw Error('Builder unavailable')
    return json(relay+'/submit',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body})
  }
}

const defaults={
  ...marketIdentity, deriveMarketWallet,prepare,
  find:findCirclePocketAction,claim:claimCirclePocketAction,record:recordCirclePocketAction,
  deployed:async(wallet:Address)=>{
    const result=await json(relay+'/deployed?address='+wallet+'&type=WALLET')
    if(typeof result?.deployed!=='boolean')throw Error('Wallet status unavailable')
    return result.deployed
  },
  lookup:(id:string)=>json(relay+'/transaction?id='+encodeURIComponent(id)),
  deposit:(wallet:Address,code:string)=>json('https://bridge.polymarket.com/deposit',{
    method:'POST',headers:{'Content-Type':'application/json','X-Builder-Code':code},
    body:JSON.stringify({address:wallet}),
  }),
  code:()=>process.env.POLYMARKET_BUILDER_CODE?.trim(),
}

// The caller supplies a verified Pocket user ID, never a client-selected address.
// No state-changing method is exposed on the status route.
export function createMarketWallet(overrides:Partial<typeof defaults>={}) {
  const d={...defaults,...overrides}
  async function resolve(userId:string,activate:boolean) {
    const owner=address(await d.marketOwner(userId))
    const wallet=address(await d.deriveMarketWallet(owner))
    if(owner===wallet)throw Error('Invalid derived wallet')
    const key={ownerId:userId,action,idempotencyKey:'poly-wallet:'+wallet.toLowerCase()}
    const previous=await d.find(userId,key.idempotencyKey,action)
    const ready=await d.deployed(wallet)
    if(previous?.resourceId && previous.status!=='completed'){
      const id=previous.resourceId
      if(!validId(id))throw Error('Invalid deployment ID')
      const list=await d.lookup(id)
      const result=Array.isArray(list)&&list.find(row=>row?.transactionID===id)
      if(!result)throw Error('Unknown deployment')
      if(['STATE_FAILED','STATE_INVALID'].includes(result.state))return {state:'failed' as const}
      if(result.state!=='STATE_CONFIRMED')return {state:'pending' as const}
      if(address(result.proxyAddress)!==wallet)throw Error('Deployment mismatch')
      if(!ready)return {state:'pending' as const}
      await d.record({...key,status:'completed',resourceId:id})
    }
    if(ready)return {state:'ready' as const,wallet,owner}
    if(previous)return {state:'pending' as const}
    if(!activate)return {state:'inactive' as const}
    const submit=await d.prepare(owner)
    const {claimed}=await d.claim(key)
    if(!claimed)return {state:'pending' as const}
    // A lost response must be reconciled by wallet address, never blindly resubmitted.
    const submission=await submit()
    if(!validId(submission?.transactionID))throw Error('Deployment not verified')
    await d.record({...key,status:'submitted',resourceId:submission.transactionID})
    return {state:'pending' as const}
  }
  return {
    status:(id:string)=>resolve(id,false),
    activate:(id:string)=>resolve(id,true),
    async fundingDestination(id:string) {
      const code=d.code()
      if(!code||!/^0x[0-9a-f]{64}$/i.test(code)||/^0x0+$/i.test(code))throw Error('Invalid builder code')
      const account=await resolve(id,false)
      if(account.state!=='ready')throw Error('Wallet not ready')
      const response=await d.deposit(account.wallet,code)
      const target=address(response?.address?.evm)
      if(target===account.wallet||target===account.owner||target===getAddress(factory)||target===getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')||target===getAddress('0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB'))throw Error('Invalid bridge address')
      return {target,market:account.wallet}
    },
  }
}

const statusDefaults={
  trading:()=>process.env.POCKET_POLYMARKET_TRADE_REVIEW==='true',
  enabled:marketIdentity.enabled,
  identity:marketIdentity.identity,
  status:createMarketWallet({deriveMarketWallet:marketIdentity.deriveMarketWallet}).status,
  balance:marketBalance,
}

export function createWalletStatus(overrides:Partial<typeof statusDefaults>={}){
  const d={...statusDefaults,...overrides}
  return async(req:Request,res:Response)=>{
    res.setHeader('Cache-Control','no-store')
    if(!d.enabled())return res.sendStatus(404)
    if(Object.keys(req.query).length)return res.sendStatus(400)
    const id=await d.identity(req).catch(()=>'')
    if(!id)return res.sendStatus(401)
    try{
      const result=await d.status(id)
      if(result.state!=='ready')return res.json({ok:true,state:result.state})
      let balanceUnits:string|null=null
      try{balanceUnits=await d.balance(result.wallet)}catch{/* setup and balance availability are independent */}
      return res.json({ok:true,state:'ready',balanceUnits,asset:'pUSD',
        ...(d.trading()&&{trading:{owner:result.owner,wallet:result.wallet}}),
        ...(process.env.POCKET_POLYMARKET_RECEIPTS==='true'&&{checkFunding:true})})
    }catch{
      return res.status(503).json({ok:false,error:'Could not check your market wallet. Try again.'})
    }
  }
}
export const marketWalletStatus=createWalletStatus()

const activationDefaults={
  enabled:()=>marketIdentity.enabled()&&process.env.POCKET_POLYMARKET_ACTIVATION==='true',
  identity:marketIdentity.identity,
  approve:consumePocketPaymentApproval,
  activate:(id:string)=>createMarketWallet().activate(id),
}

export function createActivationHandler(overrides:Partial<typeof activationDefaults>={}) {
  const d={...activationDefaults,...overrides}
  return async(req:Request,res:Response)=>{
    res.setHeader('Cache-Control','no-store')
    if(!d.enabled())return res.sendStatus(404)
    if(req.method!=='POST')return res.sendStatus(405)
    if(Object.keys(req.query).length||!req.body||Object.keys(req.body).length!==1||req.body.action!=='activate')
      return res.sendStatus(400)
    const id=await d.identity(req).catch(()=>'')
    if(!id)return res.sendStatus(401)
    const proof=req.headers['x-pocket-payment-approval']
    try{
      if(typeof proof!=='string'||!proof||!await d.approve(proof,id))return res.status(403).json({ok:false,error:'Confirm again.'})
      const {state}=await d.activate(id)
      return res.json({ok:true,state})
    }catch{
      return res.status(503).json({ok:false,error:'Could not verify wallet setup.'})
    }
  }
}
export const activateMarketWallet=createActivationHandler()
