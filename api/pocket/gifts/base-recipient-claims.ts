import {randomUUID} from 'node:crypto'
import {Interface,getAddress} from 'ethers'
import type {Address,Hex} from 'viem'
import type {BaseGiftProvider} from './base-stock-mobile.js'
import type {PoolClient} from 'pg'
import {baseReleaseRuntime} from './base-release-runtime.js'
import {verifiedDelivery} from './base-release-engine.js'
import {GiftError} from './types.js'

const abi=new Interface(['function release(bytes32)','function executeBatch((address target,uint256 value,bytes data)[] calls)'])
type DB=Pick<PoolClient,'query'>
export async function recipientClaims(db:DB,c:BaseGiftProvider,consume:(proof:string,owner:string)=>Promise<boolean>,circle?:Pick<typeof import('../../circle-solana-email.js'),'createCircleGasStationEvmChallenge'|'readCircleEvmChallenge'>){
 const escrow=c.deployment.escrow.toLowerCase()
 const runtime=baseReleaseRuntime(c)
 await db.query(`CREATE TABLE IF NOT EXISTS pocket_base_stock_claims(
  escrow text NOT NULL,gift text NOT NULL,request text NOT NULL UNIQUE,wallet text NOT NULL,
  challenge text,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(escrow,gift))`)
 async function inspect(gift:string,recipient:string,asset:string,units:bigint,unlockAt:number){
  const {rows:[claim]}=await db.query('SELECT * FROM pocket_base_stock_claims WHERE escrow=$1 AND gift=$2',[escrow,gift])
  if(!claim)return 'ready'
  const result=await c.lookup({refId:'stock-claim:'+claim.request,challengeId:claim.challenge,walletId:claim.wallet,sender:recipient})
  if(result.status==='pending')return 'resume'
  const tx=result.status==='submitted'?await runtime.adapter.receipt(result.hash):null
  if(result.status==='cancelled'||tx?.status===0){
   await db.query('DELETE FROM pocket_base_stock_claims WHERE request=$1',[claim.request])
   return 'resume'
  }
  if(!tx)return 'checking'
  const g=await runtime.adapter.readConfirmed(gift)
  if(!g.released||g.units!==units||g.unlockAt!==unlockAt||getAddress(g.recipient)!==getAddress(recipient)||getAddress(g.asset)!==getAddress(asset))return 'checking'
  const receipt=await runtime.adapter.delivery(gift,tx.hash)
  if(!receipt||!verifiedDelivery(receipt,escrow,gift,g))return 'checking'
  await db.query(`UPDATE pocket_base_stock_releases SET state='released',delivery_hash=$3,due=null,watch_at=null
   WHERE escrow=$1 AND id=$2 AND state!='released'`,[escrow,gift,receipt.hash])
  return 'delivered'
 }
 async function claim(owner:string,id:string,userToken:string,proof:string){
  if(!owner||!userToken?.trim()||userToken.length>8000||!/^[a-f0-9-]{36}$/i.test(id)||!c.claimWallet)throw new GiftError(400,'Check your gift.')
  const {rows:[row]}=await db.query(`SELECT r.*,f.review FROM pocket_base_stock_funding f JOIN pocket_base_stock_releases r
   ON r.escrow=f.escrow AND r.id=f.gift AND r.funding_hash=f.tx
   WHERE f.escrow=$1 AND f.attempt=$2 AND f.state='queued' AND f.review::jsonb->>'beneficiary'=$3
   AND r.state='waiting' AND r.unlock_at<=extract(epoch from now())`,[escrow,id,owner])
  if(!row)throw new GiftError(409,'Gift unavailable.')
  const g=JSON.parse(row.review),wallet=await c.claimWallet(owner)
  const address=getAddress(wallet.address) as Address
  const live=await runtime.verifyDeployment()
  if(live.chainId!==8453||live.codeHash.toLowerCase()!==c.deployment.codeHash.toLowerCase()||
    getAddress(live.treasury)!==getAddress(c.deployment.treasury)||!wallet.id||address!==getAddress(row.recipient)||
    address!==getAddress(g.recipient)||row.id!==g.id||getAddress(row.asset)!==getAddress(g.asset)||
    BigInt(row.units)!==BigInt(g.units)||Number(row.unlock_at)!==g.unlockAt||await c.eligibility(row.id)!==true)
    throw new GiftError(409,'Check your gift.')
  const data=abi.encodeFunctionData('release',[row.id])
  const callData=abi.encodeFunctionData('executeBatch',[[[escrow,0n,data]]]) as Hex
  if(!proof||!await consume(proof,owner))throw new GiftError(403,'Confirm with your Pocket PIN or biometrics.')
  if(await c.simulate(address,callData)!==true)throw new GiftError(409,'Check your gift.')
  const {createCircleGasStationEvmChallenge,readCircleEvmChallenge}=circle??await import('../../circle-solana-email.js')
  const {rows:[prior]}=await db.query('SELECT request,challenge,wallet FROM pocket_base_stock_claims WHERE escrow=$1 AND gift=$2',[escrow,row.id])
  if(prior&&prior.wallet!==wallet.id)throw new GiftError(409,'Check your gift.')
  if(prior?.challenge){
   const status=await readCircleEvmChallenge({chain:'base',userToken,walletId:wallet.id,walletAddress:address,challengeId:prior.challenge,stockCheck:true})
   if(status.status==='awaiting_approval')return {challengeId:prior.challenge}
   if(status.status!=='failed'||!('notSubmitted' in status&&status.notSubmitted||'stockFailure' in status&&status.stockFailure))
    throw new GiftError(409,'Claim is being confirmed.')
   await db.query('DELETE FROM pocket_base_stock_claims WHERE request=$1 AND challenge=$2',[prior.request,prior.challenge])
  }
  const request=prior&&!prior.challenge?prior.request:randomUUID()
  const result=await createCircleGasStationEvmChallenge({chain:'base',walletId:wallet.id,walletAddress:address,userToken,callData,
   idempotencyKey:request,refId:'stock-claim:'+request,beforeIssue:async()=>{
    const current=await c.claimWallet!(owner)
    if(current.id!==wallet.id||getAddress(current.address)!==address)throw new GiftError(409,'Check your gift.')
    const saved=await db.query(`INSERT INTO pocket_base_stock_claims(escrow,gift,request,wallet)
     SELECT escrow,id,$3,$4 FROM pocket_base_stock_releases WHERE escrow=$1 AND id=$2 AND state='waiting'
     ON CONFLICT(escrow,gift) DO UPDATE SET wallet=excluded.wallet WHERE pocket_base_stock_claims.request=excluded.request AND pocket_base_stock_claims.wallet=excluded.wallet RETURNING request`,[escrow,row.id,request,wallet.id])
    if(!saved.rows.length)throw new GiftError(409,'Check your gift.')
   }})
  if(!result.challengeId)throw new GiftError(503,'Check your gift.')
  await db.query('UPDATE pocket_base_stock_claims SET challenge=$2 WHERE request=$1',[request,result.challengeId])
  return {challengeId:result.challengeId}
 }
 return {claim,inspect}
}
