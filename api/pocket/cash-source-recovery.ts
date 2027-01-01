import type {CirclePocketActionRecord,recordCirclePocketAction} from '../circle-pocket-action-journal.js'
type Wallet={walletId:string;walletAddress:string}
type Discover=(chain:'base',walletId:string,ref:string)=>Promise<Record<string,unknown>[]|undefined>
export async function recoverCashSource(record:CirclePocketActionRecord,q:Wallet,save:typeof recordCirclePocketAction,
 discover:Discover=async(...args)=>(await import('../circle-solana-email.js')).findGatewayDepositTransactions(...args)){
 const m=record.metadata
 if(!m||m.txHash||m.network!=='base'||!['started','submitted'].includes(record.status)||
    !['wallet.native-swap','wallet.cash-conversion'].includes(record.action)||m.walletAddress?.toLowerCase()!==q.walletAddress.toLowerCase()||
    Date.now()-record.updatedAt<30000)return record
 const rows=await discover('base',q.walletId,record.idempotencyKey)
 if(rows?.length!==1)return record
 const tx=rows[0]
 if(!tx||tx.refId!==record.idempotencyKey||tx.walletId!==q.walletId||tx.operation!=='CONTRACT_EXECUTION'||tx.blockchain!=='BASE'||
    (tx.sourceAddress&&String(tx.sourceAddress).toLowerCase()!==q.walletAddress.toLowerCase())||
    typeof tx.txHash!=='string'||!/^0x[0-9a-f]{64}$/i.test(tx.txHash))return record
 // Recover the hash only. Existing settlement code verifies the actual execution and proceeds.
 return save({...record,status:'submitted',metadata:{...m,txHash:tx.txHash.toLowerCase()}})
}
