import {Connection,PublicKey} from '@solana/web3.js'
import bs58 from 'bs58'
import {toHex} from 'viem'

const token=new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const associated=new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const usdc=new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const minter=new PublicKey('GATEm5SoBJiSw1v2Pz1iPBgUYkXzCUJ27XSXhDfSyzVZ')
const rpc=process.env.SOLANA_RPC_URL?.trim()
export const solanaDelivery=rpc?.startsWith('https://')?new Connection(rpc,{
 commitment:'finalized',disableRetryOnRateLimit:true,
 fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(6000)})
}):undefined

const verified=new WeakSet()
export async function mainnet(client){
 if(!client)throw Error('Solana unavailable')
 if(!verified.has(client)){
  if(await client.getGenesisHash()!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('Wrong Solana network')
  verified.add(client)
 }
}

export async function recipientAccount(owner,client){
 const wallet=new PublicKey(owner)
 if(wallet.toBase58()!==owner||wallet.equals(PublicKey.default)||!PublicKey.isOnCurve(wallet.toBytes()))return null
 const [ata]=PublicKey.findProgramAddressSync([wallet.toBuffer(),token.toBuffer(),usdc.toBuffer()],associated)
 await mainnet(client)
 const account=await client.getAccountInfo(ata,'finalized')
 if(!account||account.executable||!account.owner.equals(token)||account.data.length!==165||
   !account.data.subarray(0,32).equals(usdc.toBuffer())||!account.data.subarray(32,64).equals(wallet.toBuffer())||
   account.data[108]!==1)return null
 return toHex(ata.toBytes())
}

// Only the Gateway minter can create this program-owned receipt. Its seed binds
// the exact signed spec, including the recipient token account, amount and salt.
export async function scanSolana(rows,total,client,early=false){
 const commitment=early?'confirmed':'finalized'
 if(early&&!((rows[0]?.sendReceipt?.ownWallet===true||rows[0]?.sendReceipt?.externalSend===true)&&rows[0].sendReceipt.network==='solana'&&rows[0].sendReceipt.credit===total))throw Error('Missing cash transfer receipt')
 const [row]=rows
 if(rows.length!==1||row.bankRevision||row.destinationDomain!==5||![6,26].includes(row.domain)||
    row.units!==total||!/^0x[0-9a-f]{64}$/.test(row.hash)||!/^0x[0-9a-f]{64}$/.test(row.recipient)||
    row.minter!==toHex(minter.toBytes())||row.token!==toHex(usdc.toBytes()))throw Error('Invalid Solana proof')
 await mainnet(client)
 const [proof]=PublicKey.findProgramAddressSync([Buffer.from('used_transfer_spec_hash'),Buffer.from(row.hash.slice(2),'hex')],minter)
 const account=await client.getAccountInfo(proof,commitment)
 const pending={state:'checking',cursors:{}}
 if(!account||account.executable||!account.owner.equals(minter)||account.data.length<2)return pending
 const list=await client.getSignaturesForAddress(proof,{limit:10},commitment)
 for(const item of list){
  if(item.err!==null||item.confirmationStatus!=='finalized'&&item.confirmationStatus!==commitment)continue
  const tx=await deliveryTransaction(client,item.signature,commitment)
  if(!tx?.meta||tx.meta.err!==null||tx.transaction.signatures[0]!==item.signature)continue
  const message=tx.transaction.message,loaded=tx.meta.loadedAddresses
  const keys=[...message.accountKeys,...(loaded?.writable??[]),...(loaded?.readonly??[])]
  const target=new PublicKey(Buffer.from(row.recipient.slice(2),'hex')).toBase58()
  for(const [index,outer] of message.instructions.entries()){
   const inner=tx.meta.innerInstructions?.find(g=>g.index===index)?.instructions??[]
   const calls=[{...outer,stackHeight:1},...inner]
   for(const [pos,ix] of calls.entries()){
    if(keys[ix.programIdIndex]!==minter.toBase58())continue
    const accounts=ix.accounts
    const end=accounts.findIndex(i=>keys[i]===proof.toBase58())
    if(end<2||keys[accounts[end-1]]!==target)continue
    const dest=accounts[end-1],custody=accounts[end-2]
    if(!tx.meta.postTokenBalances?.some(b=>b.accountIndex===dest&&b.mint===usdc.toBase58()&&(!(early||row.sendReceipt?.ownWallet||row.sendReceipt?.externalSend)||b.owner===row.sendReceipt.recipient)))continue
    // The recipient can spend funds in the same transaction. Verify the
    // minter's exact SPL transfer rather than relying on the net balance.
    for(const child of calls.slice(pos+1)){
     if(child.stackHeight<=ix.stackHeight)break
     if(child.stackHeight!==ix.stackHeight+1||keys[child.programIdIndex]!==token.toBase58()||child.accounts[0]!==custody)continue
     const data=Buffer.from(bs58.decode(child.data))
     if(!(data.length===9&&data[0]===3&&child.accounts[1]===dest||
          data.length===10&&data[0]===12&&data[9]===6&&keys[child.accounts[1]]===usdc.toBase58()&&child.accounts[2]===dest))continue
     if(data.readBigUInt64LE(1)===BigInt(total))return {state:'funded',transactions:[item.signature]}
    }
   }
  }
 }
 return pending
}

// web3.js 1.x rejects v1 messages even when the RPC accepts them.
async function deliveryTransaction(client,signature,commitment){
 const opts={commitment,encoding:'json',maxSupportedTransactionVersion:1}
 if(!client.rpcEndpoint)return client.getTransaction(signature,opts)
 const response=await fetch(client.rpcEndpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
  headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getTransaction',params:[signature,opts]})})
 if(!response.ok)throw Error('Solana transaction unavailable')
 const body=await response.json()
 if(body.error||body.id!==1)throw Error('Solana transaction unavailable')
 return body.result
}
