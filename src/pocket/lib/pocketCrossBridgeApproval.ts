/** A Solana challenge signs bytes only; without signed bytes/hash it is not a submitted bridge. */
export function crossBridgeAwaitsApproval(p:any,result:any){
 return p.quote?.rail==='cross'&&p.quote.execution==='circle'&&!p.approvalCompleted&&!result.approvalCompleted&&!p.signedTransaction&&!result.signedTransaction&&!p.txHash&&!result.txHash&&!['completed','failed','refunded','cancelled','not_submitted'].includes(result.status)&&!!(result.challengeId||p.challengeId)&&(p.quote.source==='solana'||!!p.submissionError)
}
export async function resumeCrossBridgeApproval(p:any,d:{request(body:Record<string,unknown>):Promise<any>;session():Promise<any>;sign(session:any,challengeId:string):Promise<any>;save(p:any):void;current():void;now?:()=>number}){
 const q=p.quote;let value={...p};let session=q.execution==='circle'&&q.source!=='solana'&&!p.txHash?await d.session():null;d.current();let result=await d.request({action:q.source==='solana'&&p.signedTransaction&&!p.txHash?'signed':'status',quoteToken:p.quoteToken,signedTransaction:p.signedTransaction,txHash:p.txHash,circleUserToken:session?.userToken});d.current()
 value={...value,...result};
 if(q.execution!=='circle'||p.txHash||value.txHash||value.approvalCompleted||p.approvalCompleted||value.signedTransaction||p.signedTransaction||['completed','failed','refunded','cancelled','not_submitted'].includes(result.status))return value
 if(q.source==='solana'&&q.expiresAt<=(d.now||Date.now)())return {...value,...await d.request({action:'cancel',quoteToken:p.quoteToken})}
 if(!value.challengeId)throw Error('Wallet approval is still being prepared. Check again.')
 session=session||await d.session();d.current()
 // Reopen only the existing challenge, never prepare or submit another bridge.
 const signed=await d.sign(session,value.challengeId);d.current()
 value={...value,approvalCompleted:true,preparingApproval:false,submissionError:undefined,...(q.source==='solana'?{signedTransaction:signed}:signed.transactionHash?{txHash:signed.transactionHash}:{})};d.save(value)
 result=await d.request({action:q.source==='solana'?'signed':'status',quoteToken:p.quoteToken,signedTransaction:value.signedTransaction,txHash:value.txHash,circleUserToken:session.userToken});d.current()
 return {...value,...result}
}
