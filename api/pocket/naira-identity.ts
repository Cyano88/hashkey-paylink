import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import type {VerifiedBankEvidence} from './naira-funding.js'

const consent='pocket-ngn-v1'
export type BankProof={stage:'pending'|'verified'; box:string; consentAt:number; expires:number}
function key(){
 const value=process.env.POCKET_NAIRA_ID_KEY
 if(!value||!/^[a-f0-9]{64}$/i.test(value))throw Error('Deposit verification is unavailable.')
 return Buffer.from(value,'hex')
}
export function bankEnabled(){
 return process.env.POCKET_NAIRA_FUNDING==='true'&&/^[a-f0-9]{64}$/i.test(process.env.POCKET_NAIRA_ID_KEY||'')
}
function context(owner:string,id:string,p:Omit<BankProof,'box'>){
 return Buffer.from(JSON.stringify([consent,owner,id,p.stage,p.consentAt,p.expires]))
}
function seal(owner:string,id:string,stage:BankProof['stage'],consentAt:number,data:object):BankProof{
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key(),iv)
 const meta={stage,consentAt,expires:stage==='pending'?consentAt+86400000:0}
 cipher.setAAD(context(owner,id,meta))
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final()])
 return {...meta,box:Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url')}
}
function open(owner:string,id:string,p:BankProof){
 const b=Buffer.from(p.box,'base64url')
 const cipher=createDecipheriv('aes-256-gcm',key(),b.subarray(0,12))
 cipher.setAAD(context(owner,id,p))
 cipher.setAuthTag(b.subarray(12,28))
 return JSON.parse(Buffer.concat([cipher.update(b.subarray(28)),cipher.final()]).toString('utf8'))
}
export function pendingNin(owner:string,id:string,nin:unknown,notice:unknown,now=Date.now()){
 if(!bankEnabled()||notice!==consent||typeof nin!=='string'||!/^\d{11}$/.test(nin))
  throw Object.assign(Error('Check your NIN and deposit consent.'),{status:400})
 return seal(owner,id,'pending',now,{nin,notice})
}
export function sessionNin(owner:string,id:string,p:BankProof){
 if(!bankEnabled()||p.stage!=='pending'||p.expires<=Date.now())throw Error('Deposit verification expired.')
 const data=open(owner,id,p)
 if(data.notice!==consent||!/^\d{11}$/.test(data.nin))throw Error('Invalid verification.')
 return data.nin as string
}
// Called only for a matched server-bound NIN job after verified Smile clearance.
export function verifyNin(owner:string,id:string,p:BankProof,reference:string,fullName:string,birthDate:string,pendingId=id){
 const number=sessionNin(owner,pendingId,p)
 if(!reference||!fullName||!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)||!Number.isFinite(Date.parse(birthDate))||new Date(birthDate).toISOString().slice(0,10)!==birthDate)throw Error('Invalid identity.')
 return seal(owner,id,'verified',p.consentAt,{verificationReference:reference,fullName,birthDate,number,type:'nationalID',notice:consent})
}
export function payerEvidence(owner:string,id:string,p:BankProof|undefined,ref:string):VerifiedBankEvidence{
 if(!bankEnabled()||p?.stage!=='verified'||!ref)throw Error('Deposit verification unavailable.')
 const data=open(owner,id,p)
 if(data.verificationReference!==ref||data.notice!==consent||data.type!=='nationalID')throw Error('Deposit verification mismatch.')
 return {owner,verificationReference:ref,fullName:data.fullName,birthDate:data.birthDate,type:data.type,number:data.number}
}

export function sealRefundBank(owner:string,verification:string,bank:string,account:string){
 return seal(owner,'refund-bank:'+verification,'verified',Date.now(),{bank,account})
}
export function openRefundBank(owner:string,verification:string,box:BankProof){
 const {bank,account}=open(owner,'refund-bank:'+verification,box)
 if(!bank||typeof account!=='string'||!/^\d{10}$/.test(account))throw Error('Invalid refund account')
 return {bank:String(bank),account}
}
