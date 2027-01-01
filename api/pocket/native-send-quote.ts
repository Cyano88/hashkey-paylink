import {POCKET_EURC} from '../../src/pocket/lib/pocketEurc.js'
import {createHmac,randomUUID,timingSafeEqual} from 'node:crypto'
import {decodeEventLog,encodeFunctionData,parseAbi,parseUnits,formatUnits,isAddress,getAddress,type Hex} from 'viem'
import {POCKET_NATIVE_FEE_ALLOWANCE_BPS} from './native-fee-policy.js'
import {evmGasRecipient,type FeeRouting} from '../../src/lib/platformFees.js'
export const nativeEvmNetworks={ethereum:{id:1,symbol:'ETH',blockchain:'ETH'},base:{id:8453,symbol:'ETH',blockchain:'BASE'},arbitrum:{id:42161,symbol:'ETH',blockchain:'ARB'},polygon:{id:137,symbol:'POL',blockchain:'MATIC'}} as const
export type NativeEvmNetwork=keyof typeof nativeEvmNetworks
export type NativeSendBinding={asset?:'EURC'|'ETH'|'POL';ownerId:string;network:NativeEvmNetwork;walletId:string;walletAddress:Hex;recipient:Hex;amount:string}
export type NativeSendQuote=NativeSendBinding&FeeRouting&{version:1;id:string;asset:'ETH'|'POL'|'EURC';amountUnits:string;feeUnits:string;totalUnits:string;callData:Hex;issuedAt:number;expiresAt:number}
const erc20Abi=parseAbi(['function transfer(address to,uint256 amount) returns(bool)','event Transfer(address indexed from,address indexed to,uint256 value)'])
const transferUnits=(b:NativeSendBinding)=>{if(b.asset!=='EURC')return nativeAmountUnits(b.amount);if(typeof b.amount!=='string'||! /^(?:0|[1-9]\d{0,59})(?:\.\d{1,6})?$/.test(b.amount))fail();const units=parseUnits(b.amount,6);if(units<=0n||units>=2n**256n)fail();return units}
const abi=parseAbi(['function executeBatch((address target,uint256 value,bytes data)[] calls)'])
const fail=()=>{throw Object.assign(Error('Transfer details changed. Review the amount and fee again.'),{status:409})}
export function nativeAmountUnits(amount:string){if(typeof amount!=='string'||! /^(?:0|[1-9]\d{0,59})(?:\.\d{1,18})?$/.test(amount))fail();const units=parseUnits(amount,18);if(units<=0n||units>=2n**256n)fail();return units}
function validateBinding(b:NativeSendBinding){if(!Object.hasOwn(nativeEvmNetworks,b.network)||!b.ownerId||!b.walletId||!isAddress(b.walletAddress)||!isAddress(b.recipient)||/^0x0{40}$/i.test(b.recipient)||b.recipient.toLowerCase()===b.walletAddress.toLowerCase())fail();if(b.asset==='EURC'&&b.network!=='base'||b.asset&&b.asset!=='EURC'&&b.asset!==nativeEvmNetworks[b.network].symbol)fail();transferUnits(b)}
export function nativeSendCallData(b:NativeSendBinding & FeeRouting,fee:bigint){validateBinding(b);if(fee<=0n)fail();return encodeFunctionData({abi,functionName:'executeBatch',args:[[b.asset==='EURC'?{target:POCKET_EURC.base.address,value:0n,data:encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[b.recipient,transferUnits(b)]})}:{target:getAddress(b.recipient),value:nativeAmountUnits(b.amount),data:'0x'},{target:evmGasRecipient(b),value:fee,data:'0x'}]]})}
// Native units throughout: no USD peg assumptions, float rounding or price-service dependency.
export function bufferedNativeFee(estimate:string){return (nativeAmountUnits(estimate)*BigInt(10000+POCKET_NATIVE_FEE_ALLOWANCE_BPS)+9999n)/10000n}
export async function quoteNativeSend(binding:NativeSendBinding,estimate:(data:Hex)=>Promise<string>,now=Date.now()):Promise<NativeSendQuote>{
 validateBinding(binding);let fee=1n
 for(let pass=0;pass<4;pass++){
  const callData=nativeSendCallData({...binding,feeRoutingVersion:2},fee),next=bufferedNativeFee(await estimate(callData))
  if(next<=fee){const amount=transferUnits(binding),total=binding.asset==='EURC'?amount:amount+fee;if(total>=2n**256n)fail();return {...binding,feeRoutingVersion:2,amount:formatUnits(amount,binding.asset==='EURC'?6:18),version:1,id:randomUUID(),asset:binding.asset==='EURC'?'EURC':nativeEvmNetworks[binding.network].symbol,amountUnits:String(amount),feeUnits:String(fee),totalUnits:String(total),callData,issuedAt:now,expiresAt:now+45000}}
  fee=next
 }
 throw Object.assign(Error('Network fees changed. Try the estimate again.'),{status:409})
}
function mac(payload:string){const key=process.env.POCKET_SWAP_QUOTE_SECRET||'';if(key.length<32)throw Error('Native transfer signing unavailable.');return createHmac('sha256',key).update('pocket:native-send:v1:'+payload).digest()}
export function sealNativeSend(q:NativeSendQuote){const payload=Buffer.from(JSON.stringify(q)).toString('base64url');return payload+'.'+mac(payload).toString('base64url')}
export function openNativeSend(token:string,ownerId:string,recovery=false,now=Date.now()):NativeSendQuote{
 if(typeof token!=='string'||token.length>12000)fail();const [payload,signature,extra]=token.split('.');if(!payload||!signature||extra)fail();const actual=Buffer.from(signature,'base64url'),expected=mac(payload);if(actual.length!==expected.length||!timingSafeEqual(actual,expected))fail()
 const q=JSON.parse(Buffer.from(payload,'base64url').toString()) as NativeSendQuote;validateBinding(q)
 if(q.ownerId!==ownerId||q.version!==1||! /^[0-9a-f-]{36}$/i.test(q.id)||q.asset!=='EURC'&&q.asset!==nativeEvmNetworks[q.network].symbol||!Number.isSafeInteger(q.issuedAt)||!Number.isSafeInteger(q.expiresAt)||q.issuedAt>now+5000||q.expiresAt-q.issuedAt!==45000)fail()
 if(!/^[1-9]\d{0,77}$/.test(q.feeUnits)||transferUnits(q).toString()!==q.amountUnits||BigInt(q.totalUnits)!==(q.asset==='EURC'?BigInt(q.amountUnits):BigInt(q.amountUnits)+BigInt(q.feeUnits))||BigInt(q.totalUnits)>=2n**256n||q.callData!==nativeSendCallData(q,BigInt(q.feeUnits)))fail();
 if(!recovery&&q.expiresAt<=now)throw Object.assign(Error('Fee estimate expired. Tap Continue to refresh it.'),{status:409,code:'NATIVE_QUOTE_EXPIRED'});return q
}
export type NativeCallTrace={type?:string;from?:string;to?:string;input?:string;value?:string;error?:string;revertReason?:string;calls?:NativeCallTrace[];logs?:{address:string;data:Hex;topics:Hex[]}[]}
/** A successful bundler receipt can contain a reverted wallet operation. */
export function revertedNativeBatch(q:{walletAddress:string;callData:string},trace:NativeCallTrace){
 const matches:boolean[]=[]
 const visit=(node:NativeCallTrace,failed=false,depth=0)=>{
  if(depth>100)throw Error('Trace too deep.')
  const reverted=failed||!!node.error||!!node.revertReason
  if(node.type==='CALL'&&node.to?.toLowerCase()===q.walletAddress.toLowerCase()&&node.input?.toLowerCase()===q.callData.toLowerCase())matches.push(reverted)
  for(const child of node.calls||[])visit(child,reverted,depth+1)
 }
 visit(trace);return matches.length===1&&matches[0]
}
/** A successful outer bundler receipt alone cannot prove a smart-account payment. */
export function confirmsNativeSend(q:NativeSendQuote,trace:NativeCallTrace){
 const same=(a:string|undefined,b:string)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase()
 const matches:NativeCallTrace[]=[]
 const walk=(node:NativeCallTrace,failed=false,depth=0)=>{if(depth>100)throw Error('Trace too deep.');const reverted=failed||!!node.error||!!node.revertReason;if(!reverted&&node.type==='CALL'&&same(node.to,q.walletAddress)&&same(node.input,q.callData))matches.push(node);for(const child of node.calls||[])walk(child,reverted,depth+1)}
 walk(trace);if(matches.length!==1)return false
 if(q.asset==='EURC'){
  const batch=matches[0],calls=batch.calls||[],transfer=encodeFunctionData({abi:erc20Abi,functionName:'transfer',args:[q.recipient,BigInt(q.amountUnits)]})
  if(calls.length!==2||calls.some(c=>c.error||c.revertReason)||calls.some(c=>!same(c.from,q.walletAddress)||c.type!=='CALL')||!same(calls[0].to,POCKET_EURC.base.address)||!same(calls[0].input,transfer)||BigInt(calls[0].value||'0')!==0n||!same(calls[1].to,evmGasRecipient(q))||BigInt(calls[1].value||'0')!==BigInt(q.feeUnits)||(calls[1].input||'0x')!=='0x')return false
  const transfers:any[]=[]
  const scan=(node:NativeCallTrace)=>{if(node.error||node.revertReason)return;for(const log of node.logs||[]){if(!same(log.address,POCKET_EURC.base.address))continue;try{const e=decodeEventLog({abi:erc20Abi,data:log.data,topics:log.topics as [Hex,...Hex[]]});if(e.eventName==='Transfer')transfers.push(e.args)}catch{}}for(const child of node.calls||[])scan(child)}
  scan(batch);return transfers.length===1&&same(transfers[0].from,q.walletAddress)&&same(transfers[0].to,q.recipient)&&transfers[0].value===BigInt(q.amountUnits)
 }
 const outgoing:NativeCallTrace[]=[]
 const scan=(node:NativeCallTrace)=>{if(node.error||node.revertReason)return;for(const child of node.calls||[]){if(same(child.from,q.walletAddress)&&child.type==='CALL'&&BigInt(child.value||'0')>0n)outgoing.push(child);scan(child)}};scan(matches[0])
 const expected=[{to:q.recipient,value:BigInt(q.amountUnits)},{to:evmGasRecipient(q),value:BigInt(q.feeUnits)}]
 return outgoing.length===2&&outgoing.every((call,index)=>!call.error&&!call.revertReason&&same(call.to,expected[index].to)&&BigInt(call.value||'0')===expected[index].value&&(!call.input||call.input==='0x'))
}
