/** Retry observes the saved intent first. It never calls execute or creates a quote. */
export async function retrySavedExchange(pending:any,request:(body:Record<string,unknown>)=>Promise<any>,approve:(challengeId:string)=>Promise<{transactionHash?:string|null}>,onApproved?:(pending:any)=>void){
 const body={action:'status',quoteToken:pending.quoteToken,...(pending.txHash?{txHash:pending.txHash}:{})}
 const status=await request(body)
 if(pending.txHash||pending.approvalCompleted||status.status!=='awaiting_approval'||!status.challengeId)return {pending,status}
 const signed=await approve(status.challengeId)
 const next={...pending,approvalCompleted:true,challengeId:status.challengeId,...(signed.transactionHash?{txHash:signed.transactionHash}:{})}
 onApproved?.(next)
 return {pending:next,status:await request({...body,...(next.txHash?{txHash:next.txHash}:{})})}
}
