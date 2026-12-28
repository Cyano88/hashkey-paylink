import {createPublicClient,createWalletClient,getAddress,http,zeroAddress,type Address} from 'viem'
import {polygon} from 'viem/chains'
import type {Request,Response} from 'express'
import {marketSignerPlan} from './polymarket-signer.js'

type Plan=typeof marketSignerPlan
type Link=Parameters<Plan>[1]
type Inventory=Parameters<Plan>[2]
type Body=NonNullable<ReturnType<Plan>['request']>
export type Setup={baseId:string;challengeId?:string;attempt:number;walletId?:string;address?:string}
type IO={
  deviceOrders?:boolean
  walletPermissions?:typeof import('./polymarket-permission.js').permissions
  originBlocked?:()=>Promise<boolean>
  orderPolicy?:(req:Request,owner:string,side:'BUY'|'SELL')=>Promise<boolean>
  orders?:typeof import('./polymarket-order-flow.js').verifiedMarketOrders
  snapshot?:typeof import('./polymarket-credentials.js').tradingSnapshot
  deposit?:(owner:Address)=>Promise<Deposit>
  identity:(req:Request)=>Promise<string>
  link:(id:string)=>Promise<Link|null|undefined>
  inventory:(token:string)=>Promise<Inventory>
  approve:(proof:string,id:string)=>Promise<boolean>
  read:(id:string)=>Promise<Setup|undefined>
  save:(id:string,update:(current:Setup|undefined)=>Setup)=>Promise<Setup>
  create:(token:string,body:Body)=>Promise<{challengeId?:string}>
  status:(token:string,id:string)=>Promise<{challenge?:{status?:string;type?:string;id?:string}}>
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
function requireMatch(value:unknown):asserts value{if(!value)throw Error('Wallet setup changed')}

// The setup record is never a trading authorization. No credentials or signatures are stored.
export async function marketSetupRequest(req:Request,res:Response,d:IO){
  res.setHeader('Cache-Control','no-store')
  const inspectDeposit=req.body?.action==='inspectMarketSigner'&&(req.body?.includeDeposit===true||req.body?.includeDeposit==='withLogin')
  const login=req.body?.action==='inspectMarketSigner'&&Object.hasOwn(req.body,'login')
  const device=d.deviceOrders===true
  const review=req.body?.action==='inspectMarketSigner'&&Object.hasOwn(req.body,'orderCheck')
  const trade=req.body?.action==='inspectMarketSigner'&&Object.hasOwn(req.body,'marketOrder')
  const snapshot=trade||review||req.body?.action==='inspectMarketSigner'&&Object.hasOwn(req.body,'tradingSnapshot')
  const transfer=req.body?.action==='inspectMarketSigner'&&Object.hasOwn(req.body,'transfer')
  const create=req.body?.action==='prepareMarketSigner'
  const activate=create&&req.body.activateDeposit===true
  const token=req.body?.userToken
  if(req.method!=='POST'||(!create&&req.body?.action!=='inspectMarketSigner')||
    typeof token!=='string'||!token.trim()||token.length>8000||Object.keys(req.body).length!==(inspectDeposit||login||activate||transfer||snapshot?3:2)||(login&&inspectDeposit)||
    !/^Bearer .+/.test(String(req.headers.authorization??'')))return res.sendStatus(400)
  let permissionDenied=false
  let permissionStep=trade&&req.body?.marketOrder?.action==='permission'?'identity':''
  const id=await d.identity(req).catch(()=>null)
  if(!id)return res.sendStatus(401)
  try{
    if(trade){
      const {validCommand}=await import('./polymarket-order-request.js')
      if(!validCommand(req.body.marketOrder))return res.sendStatus(400)
      if(!d.orderPolicy)return res.sendStatus(403)
      const command=req.body.marketOrder.action
      if(((command==='authorize'&&!device)||command==='permission')&&!req.headers['x-pocket-payment-approval'])return res.sendStatus(403)
      const {permitBridgeRequest}=await import('./polymarket-transfer.js')
      if(!permitBridgeRequest('pm-order:'+command+':'+id))return res.sendStatus(429)
      // Deployment selects the submitter. A request may assert compatibility, never switch routes.
      // Reads, cancellation and reconciliation remain available independently of new trading.
      const relay=command==='redeem'||command==='redeemSubmit'||command==='permission'||command==='permissionSubmit'
      const order=['capacity','review','authorize','submit'].includes(command)
      // Only device orders may use the dedicated wallet relay. It cannot post CLOB orders.
      if(!device&&(order||relay)&&await d.originBlocked?.())return res.sendStatus(403)
      if(device&&relay&&!d.walletPermissions)return res.sendStatus(403)
      if(command==='review'&&device!==(req.body.marketOrder.device===true))return res.sendStatus(403)
      // Require verified user eligibility even before setup. Side-specific checks repeat
      // from the journal at authorization/submission, never from a client-supplied side.
      if(device&&(command==='review'||command==='capacity'||command==='permission')&&
         await d.orderPolicy(req,id,req.body.marketOrder.input.side)!==true)return res.sendStatus(403)
    }else if(snapshot){
      const {supportedProtocol}=await import('./polymarket-credentials.js')
      if(review){
        const {validCheck}=await import('./polymarket-order-check.js')
        if(!validCheck(req.body.orderCheck))return res.sendStatus(400)
      }else if(!supportedProtocol(req.body.tradingSnapshot))return res.sendStatus(400)
      const {permitBridgeRequest}=await import('./polymarket-transfer.js')
      if(!permitBridgeRequest('market-read:'+id))return res.sendStatus(429)
    }
    if(transfer){
      const {permitBridgeRequest,requestValid}=await import('./polymarket-transfer.js')
      if(!requestValid(req.body.transfer))return res.sendStatus(400)
      if(!permitBridgeRequest(id))return res.sendStatus(429)
    }
    if(permissionStep)permissionStep='wallet'
    // These independent reads share the same authenticated identity. Validate
    // the link and matching wallet before using any of the returned data.
    const parallel=trade||transfer
    const [link,previous,inventory]=await Promise.all([d.link(id),d.read(id),parallel?d.inventory(token):undefined])
    requireMatch(link&&link.privyUserId===id)
    requireMatch(!previous||previous.baseId===link.circleWalletId)
    if(snapshot&&!previous?.walletId)return res.json({ok:true,result:{state:'setup'}})
    const wallets=inventory??await d.inventory(token)
    const prior=previous?.walletId?{walletId:previous.walletId,address:previous.address!}:undefined
    const plan=marketSignerPlan(id,link,wallets,prior,previous?.attempt??0)
    if(plan.state==='verify'){
      // Never adopt an untracked wallet just because it carries the same metadata.
      requireMatch(previous)
      if(snapshot){
        requireMatch(prior)
        if(permissionStep)permissionStep='deposit'
        const deposit=await (d.deposit??inspectWallet)(plan.address)
        if(!deposit.deployed)return res.json({ok:true,result:{state:'setup'}})
        const {tradingSnapshot}=await import('./polymarket-credentials.js')
        const account={id,walletId:plan.walletId,address:plan.address}
        if(trade){
          const {dispatchOrder,validCommand}=await import('./polymarket-order-request.js')
          const command:unknown=req.body.marketOrder
          requireMatch(validCommand(command))
          const proof=String(req.headers['x-pocket-payment-approval']??'')
          const eligible=(side:'BUY'|'SELL')=>d.orderPolicy!(req,id,side)
          if(command.action==='redeem'||command.action==='redeemSubmit'||command.action==='redeemStatus'){
            if(command.action!=='redeemStatus'&&await eligible('SELL')!==true)return res.sendStatus(403)
            const {redemption}=await import('./polymarket-redeem.js')
            const service=redemption({...account,deposit:deposit.address},d.approve)
            const result=command.action==='redeem'?await service.prepare(command.token,proof):
             command.action==='redeemSubmit'?await service.submit(command.id,command.signature):await service.status(command.id)
            return res.json({ok:true,result})
          }
          if(command.action==='capacity'){
            if(await eligible(command.input.side)!==true)return res.sendStatus(403)
            const result=await (d.snapshot??tradingSnapshot)(account,'v2',undefined,undefined,undefined,{wallet:deposit.address,input:command.input,capacity:true})
            return res.json({ok:true,result})
          }
          if(command.action==='permission'||command.action==='permissionSubmit'||command.action==='permissionStatus'){
            const {permissions}=await import('./polymarket-permission.js')
            const walletService=device&&d.walletPermissions?d.walletPermissions:permissions
            const service=walletService({...account,deposit:deposit.address},{approve:d.approve,eligible:async side=>{
              const allowed=await eligible(side)
              if(allowed!==true)permissionDenied=true
              return allowed
            }})
            const result=command.action==='permission'?await service.prepare(command.input,proof,step=>{permissionStep=step}):
              command.action==='permissionSubmit'?await service.submit(command.id,command.signature):await service.status(command.id)
            return res.json({ok:true,result})
          }
          const {verifiedMarketOrders}=await import('./polymarket-order-flow.js')
          const factory=d.orders??verifiedMarketOrders
          const api=await factory({...account,deposit:deposit.address},eligible,d.approve,device)
          if(command.action==='submit')res.setHeader?.('Cache-Control','private, no-store')
          const result=await dispatchOrder(api,command,proof).catch(error=>{
            if(command.action!=='review'||command.input.side!=='SELL')throw error
            const reason=error instanceof Error?error.message:''
            const code=reason==='Insufficient order book depth'?'SELL_DEPTH':
              reason==='Price expired'?'SELL_STALE':
              ['SELL_BALANCE','SELL_RESERVED','SELL_NO_BIDS'].includes(reason)?reason:
              reason==='Exchange check unavailable'?'SELL_EXCHANGE':'SELL_REVIEW'
            console.warn('[pm-sell-review]',code)
            res.status(409).json({ok:false,code})
            return null
          })
          if(!result)return
          if(device&&'state' in result&&result.state==='permissionRequired'&&!d.walletPermissions){
            return res.status(403).json({ok:false,code:'TRADING_PERMISSION_UNAVAILABLE'})
          }
          return res.json({ok:true,result})
        }
        const read=d.snapshot??tradingSnapshot
        const result=review?await read(account,'v2',undefined,undefined,undefined,{wallet:deposit.address,input:req.body.orderCheck}):await read(account,req.body.tradingSnapshot)
        return res.json({ok:true,result})
      }
      if(!prior)await d.save(id,current=>{
        requireMatch(current&&current.baseId===link.circleWalletId&&current.attempt===previous.attempt&&
          (!current.walletId||(current.walletId===plan.walletId&&current.address===plan.address)))
        return {baseId:current.baseId,attempt:current.attempt,walletId:plan.walletId,address:plan.address}
      })
      if(transfer){
        requireMatch(prior)
        const {marketLogin}=await import('./polymarket-credentials.js')
        const owner={id,walletId:plan.walletId,address:plan.address}
        requireMatch(await marketLogin(owner)==='saved')
        const {marketTransfer}=await import('./polymarket-transfer.js')
        const deposit=await inspectWallet(plan.address)
        requireMatch(deposit.deployed)
        const account={owner:plan.address,market:deposit.address,base:getAddress(link.circleWalletAddress)}
        const result=await marketTransfer(id,account,req.body.transfer,token,String(req.headers['x-pocket-payment-approval']??''))
        return res.json({ok:true,result})
      }
      if(activate){
        requireMatch(prior)
        const proof=req.headers['x-pocket-payment-approval']
        if(typeof proof!=='string'||!proof||!await d.approve(proof,id))return res.sendStatus(403)
        const {marketLogin}=await import('./polymarket-credentials.js')
        requireMatch(await marketLogin({id,walletId:plan.walletId,address:plan.address})==='saved')
        const deposit=await (d.deposit??inspectWallet)(plan.address)
        const {activateDeposit}=await import('./polymarket-deploy.js')
        return res.json({ok:true,deployment:await activateDeposit(plan.address,deposit)})
      }
      if(login||inspectDeposit&&req.body.includeDeposit==='withLogin'){
        const {marketLogin}=await import('./polymarket-credentials.js')
        const owner={id,walletId:plan.walletId,address:plan.address}
        if(login)return res.json({ok:true,login:await marketLogin(owner,req.body.login)})
        const [state,deposit]=await Promise.all([marketLogin(owner),(d.deposit??inspectWallet)(plan.address).catch(()=>null)])
        return res.json({ok:true,state:'created',signer:{walletId:plan.walletId,address:plan.address},deposit,login:state})
      }
      if(!inspectDeposit)return res.json({ok:true,state:'created'})
      const signer={walletId:plan.walletId,address:plan.address}
      const deposit=await (d.deposit??inspectWallet)(plan.address).catch(()=>null)
      return res.json({ok:true,state:'created',signer,deposit})
    }
    if(login||activate||transfer||snapshot)return res.sendStatus(409)
    let attempt=previous?.attempt??0
    let challengeId=previous?.challengeId
    if(challengeId){
      requireMatch(uuid.test(challengeId))
      const {challenge}=await d.status(token,challengeId)
      requireMatch(challenge?.type==='CREATE_WALLET'&&challenge.id===challengeId)
      if(challenge.status==='COMPLETE'||challenge.status==='IN_PROGRESS')return res.json({ok:true,state:'pending'})
      if(challenge.status==='FAILED'||challenge.status==='EXPIRED'){attempt++;challengeId=undefined}
      else requireMatch(challenge.status==='PENDING')
    }
    if(!create)return res.json({ok:true,state:'needsApproval'})
    const proof=req.headers['x-pocket-payment-approval']
    if(typeof proof!=='string'||!proof||!await d.approve(proof,id))return res.sendStatus(403)
    if(!challengeId){
      const claimed=await d.save(id,current=>{
        requireMatch(!current?.walletId&&(!current||current.baseId===link.circleWalletId))
        if(current?.attempt===attempt)return current
        requireMatch((!current&&attempt===0)||(current&&current.attempt===attempt-1&&current.challengeId===previous?.challengeId))
        return {baseId:link.circleWalletId,attempt}
      })
      challengeId=claimed.challengeId
      if(!challengeId){
        const next=marketSignerPlan(id,link,wallets,undefined,attempt)
        requireMatch(next.state==='needsApproval')
        const issued=await d.create(token,next.request)
        const key=issued.challengeId
        requireMatch(key&&uuid.test(key))
        await d.save(id,current=>{
          requireMatch(current&&current.baseId===link.circleWalletId&&current.attempt===attempt&&!current.walletId&&
            (!current.challengeId||current.challengeId===key))
          return {...current,challengeId:key}
        })
        challengeId=key
      }
    }
    requireMatch(uuid.test(challengeId))
    return res.json({ok:true,state:'approval',challengeId})
   }catch{
    if(permissionDenied)return res.sendStatus(403)
    if(permissionStep)console.warn('[pm-permission] prepare failed',permissionStep)
    return res.status(409).json({ok:false,error:'Could not verify market setup.'})
  }
}

type Deposit={address:Address;deployed:boolean}
async function inspectWallet(owner:Address):Promise<Deposit>{
  const {RelayClient}=await import('@polymarket/builder-relayer-client')
  const rpc=process.env.POLYMARKET_RPC_URL||process.env.POLYGON_RPC_URL
  const chain=rpc?{...polygon,rpcUrls:{default:{http:[rpc]}}}:polygon
  const transport=http(undefined,{timeout:3000,retryCount:0})
  const client=createPublicClient({chain,transport})
  const wallet=createWalletClient({account:owner,chain,transport})
  const relay=new RelayClient('https://relayer-v2.polymarket.com',137,wallet,undefined,undefined,{chain})
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    const address=getAddress(await Promise.race([relay.deriveDepositWalletAddress(),
      new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error()),5000)})]))
    if(address===owner||address===zeroAddress)throw Error()
    const [chainId,code]=await Promise.all([client.getChainId(),client.getCode({address})])
    if(chainId!==137)throw Error()
    return {address,deployed:!!code&&code!=='0x'}
  }finally{clearTimeout(timer)}
}
