// New value movement only. Already-broadcast transactions still need their original verifier.
export function pausedBridge():never {
 throw Object.assign(Error('This route is temporarily unavailable.'),{status:503,code:'route_unavailable'})
}
export function supportedLifiPair(i:{source:string;destination:string;from:string;to:string;purpose?:string}){
 return i.source==='base'&&i.destination==='celo'&&(i.from==='cNGN'||i.from==='USDC')&&i.to==='cNGN'&&!i.purpose||
  i.source==='celo'&&i.destination==='base'&&i.from==='cNGN'&&i.to==='USDC'
}
export function blockRelayWrite(action:unknown){
 return action!=='status'&&action!=='cancel'
}
export const unavailable={ok:false,code:'route_unavailable',error:'This route is temporarily unavailable.'}
// LI.FI can nest bridge and exchange steps below an unrelated top-level provider.
export function assertNoRelayTool(data:unknown,depth=0):void{
 if(!data||typeof data!=='object')return
 if(depth>32)pausedBridge()
 for(const [key,value] of Object.entries(data)){
  if(/^(tool|bridge|exchange|key|provider)$/i.test(key)&&typeof value==='string'&&/relay/i.test(value))pausedBridge()
  assertNoRelayTool(value,depth+1)
 }
}
