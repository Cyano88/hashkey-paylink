import {parseTransaction,recoverTransactionAddress,keccak256,type Hex,type TransactionSerialized} from 'viem'
export type StockSigningIntent={owner:Hex;to:Hex;data:Hex;value:bigint;nonce:number;gas:bigint;gasPrice:bigint}
export async function stockSignedOwnerMatches(serialized:Hex,owner:string){
 try{return parseTransaction(serialized).chainId===196&&(await recoverTransactionAddress({serializedTransaction:serialized as TransactionSerialized})).toLowerCase()===owner.toLowerCase()}catch{return false}
}
/** Signing cannot authorize a different owner, chain, call, nonce or fee. */
export async function validateStockSignedTransaction(serialized:Hex,intent:StockSigningIntent){
 const tx=parseTransaction(serialized)
 if(tx.type!=='legacy'||tx.chainId!==196||tx.to?.toLowerCase()!==intent.to.toLowerCase()||(tx.data||'0x').toLowerCase()!==intent.data.toLowerCase()||(tx.value||0n)!==intent.value||tx.nonce!==intent.nonce||tx.gas!==intent.gas||tx.gasPrice!==intent.gasPrice)throw Error('Signed trade changed. Review the trade again.')
 if((await recoverTransactionAddress({serializedTransaction:serialized as TransactionSerialized})).toLowerCase()!==intent.owner.toLowerCase())throw Error('Signed trade wallet changed.')
 return keccak256(serialized)
}
