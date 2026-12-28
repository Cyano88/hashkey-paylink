import type {Hex} from 'viem'
import {validCheck,type CheckOrder} from './polymarket-order-check.js'
import type {marketOrders} from './polymarket-order-flow.js'

type Permission={action:'redeem';token:string}|{action:'redeemSubmit';id:string;signature:Hex}|{action:'redeemStatus';id:string}|{action:'capacity';input:CheckOrder}|{action:'permission';input:CheckOrder}|{action:'permissionStatus';id:string}|{action:'permissionSubmit';id:string;signature:Hex}
type Command={action:'recover'}|{action:'review';input:CheckOrder;toleranceBps?:200;attributed?:true;device?:true}|{action:'authorize'|'cancel'|'status';id:string}|{action:'submit';id:string;signature:Hex}
export function validCommand(value:unknown):value is Command|Permission{
 if(!value||typeof value!=='object'||Array.isArray(value))return false
 const o=value as Record<string,unknown>
 const count=Object.keys(o).length
 if(o.action==='redeem')return count===2&&typeof o.token==='string'&&/^[1-9][0-9]{0,77}$/.test(o.token)
 if(o.action==='recover')return count===1
 if(o.action==='capacity'||o.action==='review'||o.action==='permission')return (count===2||o.action==='review'&&o.toleranceBps===200&&(count===3||(count===4||count===5&&o.device===true)&&o.attributed===true))&&validCheck(o.input)&&(o.input.side==='SELL'||!!o.input.spend)
 if(typeof o.id!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(o.id))return false
 if(o.action==='redeemSubmit'||o.action==='submit'||o.action==='permissionSubmit')return count===3&&typeof o.signature==='string'&&/^0x[0-9a-f]{130}$/i.test(o.signature)
 return count===2&&(o.action==='redeemStatus'||o.action==='permissionStatus'||o.action==='cancel'||o.action==='status'||o.action==='authorize')
}
export async function dispatchOrder(api:ReturnType<typeof marketOrders>,command:Command,proof:string){
 switch(command.action){
  case 'recover':return api.recover()
  case 'review':return api.review(command.input,command.toleranceBps,command.attributed,command.device)
  case 'authorize':{
   const data=await api.authorize(command.id,proof)
   // The app builds the exact typed data from the reviewed order. Never send arbitrary signing instructions.
   const {salt,timestamp,builder}=data.message.contents
   return {state:'sign',id:command.id,salt,timestamp,...(builder&&{builder})}
  }
  case 'cancel':return {id:command.id,...await api.cancel(command.id)}
  case 'status':{
   const result=await api.status(command.id)
   return {id:command.id,...result,...('fills' in result&&{receipt:await api.receipt(command.id)})}
  }
  case 'submit':return {id:command.id,...await api.submit(command.id,command.signature)}
 }
}
