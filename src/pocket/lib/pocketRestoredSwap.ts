/** On reopening, only the server can prove cancellation or settlement. */
export async function reconcileRestoredSwap(saved:{quoteToken:string;approvalFinished?:boolean;txHash?:string;signedTransaction?:string},request:(body:Record<string,unknown>)=>Promise<any>){
 let state=await request({action:'status',quoteToken:saved.quoteToken})
 const signed=!!(saved.approvalFinished||saved.txHash||saved.signedTransaction)
 if(!signed&&!state.txHash&&!state.signedTransaction&&state.status==='awaiting_approval')state=await request({action:'cancel',quoteToken:saved.quoteToken})
 const terminal=['completed','failed','refunded'].includes(state.status)
 const unsigned=!signed&&!state.txHash&&!state.signedTransaction&&['cancelled','not_submitted'].includes(state.status)
 return {state,forget:terminal||unsigned}
}