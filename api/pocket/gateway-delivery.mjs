import {padHex,toHex,encodePacked,keccak256,parseAbiItem,decodeEventLog} from 'viem'
const event=parseAbiItem('event AttestationUsed(address indexed token,address indexed recipient,bytes32 indexed transferSpecHash,uint32 sourceDomain,bytes32 sourceDepositor,bytes32 sourceSigner,uint256 value)')
export const address=word=>'0x'+word.slice(-40)
const same=(x,y)=>typeof x==='string'&&x.toLowerCase()===y
function check(v){if(!v)throw Error('Gateway review required')}

// Circle TransferSpecLib.getHash uses the packed wire format, including hook length.
export function transferHash(s){return keccak256(encodeTransferSpec(s))}
export function encodeTransferSpec(s){
  check(s.hookData==='0x'&&s.version===1)
  return encodePacked(['bytes4','uint32','uint32','uint32',...Array(8).fill('bytes32'),'uint256','bytes32','uint32'],
    ['0xca85def7',s.version,s.sourceDomain,s.destinationDomain,s.sourceContract,s.destinationContract,
      s.sourceToken,s.destinationToken,s.sourceDepositor,s.destinationRecipient,s.sourceSigner,s.destinationCaller,s.value,s.salt,0])
}

function matches(log,row){
  if(log.removed||!same(log.address,row.minter))return false
  try{
    const {args:a}=decodeEventLog({abi:[event],topics:log.topics,data:log.data,strict:true})
    return a.transferSpecHash===row.hash&&same(a.token,row.token)&&same(a.recipient,row.recipient)&&
      a.sourceDomain===(row.domain??26)&&a.sourceDepositor===row.source&&a.sourceSigner===row.source&&a.value===BigInt(row.units)
  }catch{return false}
}

export async function scanDelivery(row,base){
  return scanAt(row,base,'finalized')
}

// This is evidence of a deposit, never authorization to unlock funds or mark a bank payout settled.
export async function recentBankMint(row,base){
  if(!row.recent||!row.bankRevision||!/^0x[a-f0-9]{64}$/.test(row.hash))return null
  // One indexed lookup scoped to this exact server-signed transfer. No wallet history scan.
  const logs=await base.getLogs({address:row.minter,event,args:{transferSpecHash:row.hash},fromBlock:BigInt(row.cursor),toBlock:'latest'})
  if(logs.length!==1||!matches(logs[0],row)||!/^0x[a-f0-9]{64}$/.test(logs[0].transactionHash))return null
  // Check canonical receipt, confirmations, exact USDC mint and attestation independently.
  const {tx}=await observedBankMint(row,base,logs[0].transactionHash)
  return tx??null
}

export async function observedBankMint(row,base,depositHash){
  check(row.bankRevision&&[6,26].includes(row.domain)&&row.minter==='0x2222222d7164433c4c09b0b0d809a9b52c04c205'&&
    row.token==='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'&&/^0x[a-f0-9]{64}$/.test(row.hash))
  const hint=typeof depositHash==='string'&&/^0x[0-9a-f]{64}$/i.test(depositHash)?depositHash.toLowerCase():undefined
  return scanAt(row,base,'latest',hint)
}
// A single recovery pass shares a consistent finality snapshot. Never cache across passes.
export function deliveryBatch(client){
 const reads=new Map()
 function once(key,read){
  if(!reads.has(key))reads.set(key,read())
  return reads.get(key)
 }
 const base={
  getBlockNumber:client.getBlockNumber?()=>once('head',()=>client.getBlockNumber({cacheTime:0})):undefined,
  getChainId:()=>once('chain',()=>client.getChainId()),
  getBlock:q=>once('block:'+(q.blockTag??q.blockNumber),()=>client.getBlock(q)),
  getTransactionReceipt:q=>once('receipt:'+q.hash,()=>client.getTransactionReceipt(q)),
  getLogs:q=>client.getLogs(q)
 }
 return (rows,total,observed,early=false)=>scanUnifiedDelivery(rows,total,base,observed,early)
}
export const serviceBatch=rows=>[1,2].includes(rows?.length)&&rows.every(r=>serviceTransfer(r)&&r.serviceRevision===rows[0].serviceRevision)

export const serviceTransfer=row=>/^[0-9a-f]{64}$/.test(row?.serviceRevision??'')&&
  !row.bankRevision&&!row.sendReceipt&&(row.destinationDomain??6)===6&&[6,26].includes(row.domain)
const cashTransfer=row=>row.sendReceipt?.ownWallet===true||row.sendReceipt?.externalSend===true
async function scanAt(row,base,blockTag,knownTx,mintCount=1){
  let height,earlyReceipt
  if(blockTag==='latest'&&knownTx&&row.bankRevision&&base.getBlockNumber){
    const [chain,latest,receipt]=await Promise.all([
      base.getChainId(),base.getBlockNumber({cacheTime:0}),base.getTransactionReceipt({hash:knownTx})
    ])
    earlyReceipt={receipt}
    check(chain===8453&&row.destinationDomain!==26)
    height=latest
  }else if(blockTag==='latest'&&(cashTransfer(row)||serviceTransfer(row))){
    const [chain,head]=await Promise.all([base.getChainId(),base.getBlockNumber
      ?base.getBlockNumber({cacheTime:0}):base.getBlock({blockTag}).then(block=>block.number)])
    check(chain===(row.destinationDomain===26?5042:8453)&&typeof head==='bigint')
    height=head
  }else{
    check(await base.getChainId()===(row.destinationDomain===26?5042:8453))
    height=(await base.getBlock({blockTag})).number
  }
  const number=blockTag==='latest'?height-2n:height
  const fromBlock=BigInt(row.cursor)
  if(typeof number!=='bigint'||number<fromBlock)return {}
  if(knownTx){
    const receipt=earlyReceipt?earlyReceipt.receipt:await base.getTransactionReceipt({hash:knownTx})
    check(receipt?.status==='success'&&receipt.transactionHash===knownTx&&
      typeof receipt.blockNumber==='bigint'&&receipt.blockNumber>=fromBlock&&
      /^0x[0-9a-f]{64}$/.test(receipt.blockHash))
    if(receipt.blockNumber>number)return {}
    const attestations=receipt.logs.filter(l=>matches(l,row))
    check(attestations.length===1&&attestations[0].transactionHash===knownTx&&
      attestations[0].blockHash===receipt.blockHash&&attestations[0].blockNumber===receipt.blockNumber)
    return verifyReceipt(row,base,receipt,undefined,mintCount)
  }
  const toBlock=number<fromBlock+499n?number:fromBlock+499n
  const logs=await base.getLogs({address:row.minter,event,args:{transferSpecHash:row.hash},fromBlock,toBlock})
  check(Array.isArray(logs))
  if(!logs.length){
    return {cursor:toBlock+1n}
  }else{
    const [log]=logs
    check(logs.length===1&&matches(log,row)&&log.blockNumber>=fromBlock&&log.blockNumber<=toBlock&&
      /^0x[0-9a-f]{64}$/.test(log.transactionHash)&&/^0x[0-9a-f]{64}$/.test(log.blockHash))
    // Read the canonical block alongside the receipt for cash sends and withdrawals.
    const [r,block]=await Promise.all([base.getTransactionReceipt({hash:log.transactionHash}),
      blockTag==='latest'&&(cashTransfer(row)||serviceTransfer(row))?base.getBlock({blockNumber:log.blockNumber}):undefined])
    check(r.status==='success'&&r.transactionHash===log.transactionHash&&r.blockNumber===log.blockNumber&&
      r.blockHash===log.blockHash&&r.logs.some(l=>matches(l,row)&&l.logIndex===log.logIndex))
    return verifyReceipt(row,base,r,block,mintCount)
  }
}
async function verifyReceipt(row,base,r,block,mintCount=1){
    if(row.bankRevision||cashTransfer(row)||serviceTransfer(row)){
      const transfer=keccak256(toHex('Transfer(address,address,uint256)'))
      check(r.logs.filter(l=>!l.removed&&same(l.address,row.token)&&l.topics.length===3&&
        l.topics[0]===transfer&&l.topics[1]===padHex('0x00')&&l.topics[2]===padHex(row.recipient)&&
        l.blockNumber===r.blockNumber&&l.blockHash===r.blockHash&&l.transactionHash===r.transactionHash&&l.data===toHex(BigInt(row.units),{size:32})).length===mintCount)
    }
    check((block??await base.getBlock({blockNumber:r.blockNumber})).hash===r.blockHash)
    return {tx:r.transactionHash}
}


// Input must come from the server's original transfer plan, never an HTTP body.
// Partial delivery cannot release a funding lock or trigger the provider payout.
export async function scanUnifiedDelivery(rows,total,base,observed=null,early=false){
  const r=rows?.[0],receipt=r?.sendReceipt
  const cash=rows?.length===1&&!r.bankRevision&&cashTransfer(r)&&
   receipt.recipient===r.recipient&&receipt.credit===total&&receipt.network===(r.destinationDomain===26?'arc':'base')
  const service=serviceBatch(rows)
  if(early)check((cash||service)&&!observed)
  check(Array.isArray(rows)&&rows.length>=1&&rows.length<=3&&typeof total==='string'&&/^[1-9]\d{0,17}$/.test(total))
  const seen=new Set(),domains=new Set()
  let sum=0n
  for(const row of rows){
    check([5,6,26].includes(row.domain)&&!domains.has(row.domain)&&!seen.has(row.hash)&&
      /^0x[0-9a-f]{64}$/.test(row.hash)&&/^0x[0-9a-f]{64}$/.test(row.source)&&
      row.minter==='0x2222222d7164433c4c09b0b0d809a9b52c04c205'&&
      (row.destinationDomain===26?rows.length===1&&!row.bankRevision&&row.token==='0x3600000000000000000000000000000000000000':
       (row.destinationDomain??6)===6&&row.token==='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913')&&
      row.recipient===rows[0].recipient&&/^0x[0-9a-f]{40}$/.test(row.recipient)&&
      typeof row.units==='string'&&/^[1-9]\d{0,17}$/.test(row.units))
    seen.add(row.hash);domains.add(row.domain);sum+=BigInt(row.units)
  }
  check(sum===BigInt(total))
  if(observed!==null){
    check(Array.isArray(observed)&&observed.length===1&&typeof observed[0]==='string'&&/^0x[a-f0-9]{64}$/.test(observed[0])&&
      (service||rows.length===1&&(rows[0].bankRevision||cash))&&[6,26].includes(rows[0].domain))
  }
  const transactions=[],cursors={}
  for(const row of rows){
    const result=await scanAt(row,base,early?'latest':'finalized',observed?.[0],service?rows.filter(p=>p.units===row.units).length:1)
    if(result.tx)transactions.push(result.tx)
    else if(!early&&result.cursor!==undefined)cursors[row.hash]=String(result.cursor)
  }
  if(transactions.length!==rows.length||(service&&new Set(transactions).size!==1))return {state:'checking',cursors}
  return {state:'funded',transactions:[...new Set(transactions)]}
}
