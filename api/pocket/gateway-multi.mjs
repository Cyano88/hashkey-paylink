// Bind each Base cash authorization to the authenticated sender and the reviewed transfer.
import {expiredBeforeDispatch} from './gateway-dispatch.mjs'
import {createHmac,createPublicKey,verify,timingSafeEqual} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {encodePacked,hashTypedData} from 'viem'
import {linkedSources,prepareServiceSplit,prepareUnified,prepareBaseSend} from './gateway-unified.js'

import {address,encodeTransferSpec,transferHash} from './gateway-delivery.mjs'
import {gatewayTypedData} from './gateway-arc-spend.mjs'
import {checkGatewaySignature} from './gateway-arc-signature.mjs'

function check(ok){if(!ok)throw Error('Review this payment again')}
// Six-decimal USDC units. The fee is added to the full Paycrest deposit.
export function validBankQuote(quote){
 const credit=BigInt(quote.credit),debit=BigInt(quote.maxDebit)
 return credit>0n&&debit>=credit&&debit<=BigInt(Number.MAX_SAFE_INTEGER)
}
const chains={26:'arc',6:'base',5:'solana'}
function signing(intent){
 const domain=intent.spec.sourceDomain
 if(domain!==5)return {domain,...gatewayTypedData(intent)}
 const spec=encodeTransferSpec(intent.spec)
 check(spec.length===682)
 const message=encodePacked(['bytes16','bytes4','uint256','uint256','uint32','bytes'],
  ['0xff'+'00'.repeat(15),'0x070afbc2',BigInt(intent.maxBlockHeight),BigInt(intent.maxFee),340,spec])
 return {domain,message}
}
function serviceSet(intents){
 check(intents.length===2&&new Set(intents.map(i=>i.spec.sourceDomain)).size===2)
 const signer=intents[0].spec.sourceSigner
 check(intents.every(({spec:s})=>[26,6].includes(s.sourceDomain)&&s.sourceSigner===signer&&s.sourceDepositor===signer&&s.destinationDomain===6))
 const {types,domain}=gatewayTypedData(intents[0]).data
 const data={domain,types:{...types,BurnIntentSet:[{name:'intents',type:'BurnIntent[]'}]},primaryType:'BurnIntentSet',message:{intents}}
 return {digest:hashTypedData(data),data}
}
function verifySol(intent,signature){
 check(typeof signature==='string'&&/^0x[0-9a-f]{128}$/i.test(signature))
 const key=createPublicKey({type:'spki',format:'der',key:Buffer.from('302a300506032b6570032100'+intent.spec.sourceSigner.slice(2),'hex')})
 check(verify(null,Buffer.from(signing(intent).message.slice(2),'hex'),key,Buffer.from(signature.slice(2),'hex')))
}

export function multiAuthorization({pilotOwner,secret,readPayment,
 recordBankFee,serviceSplit=false,servicePayment=false,bankPayment=false,sendOnly=true,sourceDomain=6,readLink,readWallet,clients,authorize,journal,request,now=Date.now}){
 check((sourceDomain===6||sourceDomain===26)&&sendOnly===true&&typeof pilotOwner==='string'&&pilotOwner&&Buffer.isBuffer(secret)&&secret.length>=32&&typeof request==='function')
 check(!servicePayment||!bankPayment)
 check(!serviceSplit||(servicePayment&&sourceDomain===26))
 const mac=body=>createHmac('sha256',secret).update((serviceSplit?'pocket-service-split-v1.':servicePayment?'pocket-service-v1.':bankPayment?'pocket-bank-direct-v1.':sendOnly?'pocket-base-send-v1.':'pocket-gateway-multi-v1.')+body).digest()
 async function context(owner,payment,review=false,expected,reviewed){
  check(owner===pilotOwner&&typeof payment==='string'&&payment)
  const links={}
  // One wallet snapshot per context. The pre-dispatch recipient check reads again.
  const reads=new Map()
  const read=key=>{
   if(!reads.has(key))reads.set(key,readLink(key))
   return reads.get(key)
  }
  const [quote,{sources:all,base}]=await Promise.all([readPayment(owner,payment,bankPayment?undefined:read),linkedSources(owner,async key=>{
   const link=await read(key)
   if(link)links[link.chain]=link
   return link
  })])
  check(base&&quote.owner===owner&&quote.payment===payment&&quote.state==='review'&&quote.payer===base.depositor&&
   (servicePayment?['bill','esim'].includes(quote.kind)&&payment.startsWith('service:'+quote.kind+':')&&
      quote.destinationDomain===6&&!quote.receiver&&!quote.ownWallet&&!quote.withdrawMax:
    bankPayment?quote.kind==='bank'&&payment.startsWith('bank-direct:'):sendOnly?quote.kind==='send'&&payment.startsWith('cash-send:'):['bank','bill'].includes(quote.kind))&&typeof quote.revision==='string'&&quote.revision&&
   Number.isSafeInteger(quote.expiresAt)&&quote.expiresAt>now())
  const sources=all.filter(s=>s.domain===6||s.domain===sourceDomain)
  const selected=sources.find(s=>s.domain===sourceDomain)
  check(selected)
  const ids=sources.map(s=>links[chains[s.domain]].circleWalletId)
  const to=bankPayment?6:quote.destinationDomain??6
  check(to===6||to===26||to===5)
  const binding={...(sendOnly?{recipient:quote.recipient,payer:quote.payer}:{}),owner,payment,ids,sources,total:quote.total,kind:quote.kind,revision:quote.revision,expires:quote.expiresAt}
  if(expected)check(isDeepStrictEqual(binding,expected))
  const withdrawal=expected&&sendOnly&&!bankPayment&&quote.ownWallet===true
  const pricing=serviceSplit?prepareServiceSplit(sources,quote.total,quote.recipient,request,reviewed):sendOnly?prepareBaseSend(selected,quote.recipient,quote.total,request,review&&quote.withdrawMax===true&&!bankPayment?'withdrawMax':review,to,bankPayment||(!review&&quote.ownWallet===true)):prepareUnified({sources,total:quote.total,funding:'gateway-'+quote.kind},{request})
  // Only an authenticated, bound self withdrawal may start these read-only checks early.
  const [estimate,preflight]=await Promise.all([pricing,withdrawal?Promise.all([
   readWallet(owner,links[chains[sourceDomain]].circleWalletId),
   to===5?null:clients[chains[to]].getChainId(),
   to===5?null:clients[chains[to]].getBlockNumber({cacheTime:0})
  ]):null])
  if(sendOnly&&estimate.state!=='estimate'){
   const error=Error('cash-'+estimate.state)
   if(servicePayment&&review&&estimate.state==='insufficient'&&estimate.shortfall){
    // Display values only. No signing data or dispatch token for an unfunded payment.
    error.shortfall={...estimate.shortfall,credit:binding.total,payment,expiresAt:Math.min(binding.expires,now()+60000)}
   }
   throw error
  }
  check(estimate.state==='estimate')
  return {links,estimate,ownWallet:quote.ownWallet===true,binding,preflight}
 }
 async function prepare(owner,payment){
  const {binding,estimate}=await context(owner,payment,true)
  const {intents,estimatedFee,maxDebit,credit}=estimate
  const expiresAt=Math.min(binding.expires,now()+60000)
  check(expiresAt>now())
  const body=Buffer.from(JSON.stringify({binding,intents,estimatedFee,expiresAt})).toString('base64url')
  const digest=mac(body)
  return {payment,credit,estimatedFee,maxDebit,expiresAt,legs:intents.map(signing),...(serviceSplit?{set:serviceSet(intents)}:{}),
   digest:'0x'+digest.toString('hex'),token:body+'.'+digest.toString('base64url')}
 }
 async function confirm(owner,payment,token,signatures){
  check(owner===pilotOwner&&typeof token==='string'&&token.length<=16384)
  const [body,tag,...rest]=token.split('.')
  const digest=mac(body)
  check(!rest.length&&tag&&/^[A-Za-z0-9_-]{43}$/.test(tag)&&timingSafeEqual(Buffer.from(tag),Buffer.from(digest.toString('base64url'))))
  const {binding,intents,estimatedFee,expiresAt}=JSON.parse(Buffer.from(body,'base64url').toString())
  check(binding.owner===owner&&binding.payment===payment)
  const known=await journal.lookup(owner,payment)
  if(known)return known
  check(expiresAt>now()&&Array.isArray(signatures)&&signatures.length===(serviceSplit?1:intents.length))
  const set=serviceSplit?serviceSet(intents):null
  const batch=intents.map((burnIntent,i)=>{
   const domain=burnIntent.spec.sourceDomain
   const {domain:d,signature}=signatures[set?0:i]
   check(d===(set?26:domain)&&typeof signature==='string')
   return {burnIntent,signature,...(domain===5?{}:{contractSigner:true})}
  })
  // Only elapsed stages, never wallet addresses, signatures or payment identifiers.
  let timedWithdrawal=false
  let last=performance.now()
  const times={}
  function mark(label){
   if(!bankPayment&&!timedWithdrawal)return
   const at=performance.now()
   times[label]=Math.round(at-last)
   last=at
  }
  return journal.start({owner,payment,sources:binding.sources,review:async()=>{
   let stage='quote'
   try{
   const {estimate,links,ownWallet,preflight}=await context(owner,payment,false,binding,intents)
   timedWithdrawal=sendOnly&&!bankPayment&&ownWallet&&batch.length===1
   mark(timedWithdrawal?'quoteWalletNetwork':'quote')
   stage='recipient-binding'
   if(bankPayment)check(validBankQuote(estimate))
   check(estimate.intents.length===intents.length)
   const to=intents[0].spec.destinationDomain
   check((to===6||(to===26||to===5)&&!bankPayment)&&intents.every(i=>i.spec.destinationDomain===to))
   stage='network'
   const destinationClient=clients[chains[to]]
   const withdrawal=timedWithdrawal
   const parallelDestination=bankPayment||servicePayment||(withdrawal&&to!==5)
   let cursor=null
   if(bankPayment){
    check(to===6&&batch.length===1)
   }else if(to!==5&&!parallelDestination){
    check(await destinationClient.getChainId()===(to===26?5042:8453))
    cursor=await destinationClient.getBlockNumber({cacheTime:0})
   }
   if(!parallelDestination&&to!==5)check(typeof cursor==='bigint'&&cursor>0n)
   const proofs=await Promise.all(batch.map(async({burnIntent:intent,signature},i)=>{
    const {spec:s}=intent,domain=s.sourceDomain,chain=chains[domain],link=links[chain]
    const current=estimate.intents[i]
    // A quote may move within the signed ceiling. Submit the original signed intent.
    stage='signed-intent'
    check(isDeepStrictEqual({...current.spec,salt:s.salt},s))
    stage='fee'
    if(BigInt(current.maxFee)>BigInt(intent.maxFee))throw Error('cash-fee-changed')
    stage='wallet'
    // Self withdrawals already started these reads with pricing. Validate them before dispatch.
    let wallet
    if(withdrawal){
     check(domain===sourceDomain&&to===estimate.intents[i].spec.destinationDomain&&preflight)
     wallet=preflight[0]
     if(to!==5){
      check(preflight[1]===(to===26?5042:8453)&&typeof preflight[2]==='bigint'&&preflight[2]>0n)
      cursor=preflight[2]
     }
    }else if(parallelDestination){
     const [record,network,block]=await Promise.all([
      readWallet(owner,link.circleWalletId,chain),destinationClient.getChainId(),destinationClient.getBlockNumber({cacheTime:0})
     ])
     check(network===(to===26?5042:8453)&&typeof block==='bigint'&&block>0n)
     cursor=block
     wallet=record
    }else wallet=await readWallet(owner,link.circleWalletId)
    if(!withdrawal)mark('walletAndNetwork')
    stage='signature'
    const client=clients[chain]
    let height
    if(domain===5){
     check(wallet.id===link.circleWalletId&&wallet.address===link.circleWalletAddress&&wallet.custodyType==='ENDUSER'&&
      wallet.state==='LIVE'&&wallet.blockchain==='SOL'&&await client.getGenesisHash()==='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')
     verifySol(intent,signature)
     height=await client.getBlockHeight('confirmed')
     check(Number.isSafeInteger(height))
    }else{
     check(await checkGatewaySignature({owner,link,wallet,digest:set?.digest??signing(intent).digest,signature},client,chain,bankPayment||servicePayment||withdrawal))
     height=await client.getBlockNumber({cacheTime:0})
     check(typeof height==='bigint')
    }
    stage='block-height'
    check(height>0&&BigInt(height)<BigInt(intent.maxBlockHeight))
    if(to===5)return {domain,destinationDomain:5,source:s.sourceDepositor,units:s.value,hash:transferHash(s),minter:s.destinationContract,token:s.destinationToken,recipient:s.destinationRecipient}
    return {...(to===26?{destinationDomain:to}:{}),...(bankPayment?{bankRevision:binding.revision}:{}),domain,source:s.sourceDepositor,units:s.value,hash:transferHash(s),cursor:String(cursor),
     minter:address(s.destinationContract),token:address(s.destinationToken),recipient:address(s.destinationRecipient)}
   }))
   mark('signature')
   stage='recipient-recheck'
   const final=await readPayment(owner,payment)
   if(withdrawal)check(final.ownWallet===true)
   check(final.owner===owner&&final.payment===payment&&final.state==='review'&&final.revision===binding.revision&&
    final.total===binding.total&&final.kind===binding.kind&&final.expiresAt===binding.expires&&(sendOnly?final.payer===binding.payer&&final.recipient===binding.recipient&&final.recipient===(to===5?intents[0].spec.destinationRecipient:address(intents[0].spec.destinationRecipient)):final.payer===address(intents[0].spec.destinationRecipient)))
   if(servicePayment){
    check(proofs.length===(serviceSplit?2:1)&&to===6)
    check(proofs.every(p=>p.recipient===final.recipient)&&proofs.reduce((n,p)=>n+BigInt(p.units),0n)===BigInt(binding.total))
    for(const p of proofs)p.serviceRevision=binding.revision
    proofs[0].serviceMaxDebit=String(intents.reduce((n,i)=>n+BigInt(i.maxFee),BigInt(binding.total)))
   }
   if(!bankPayment&&sendOnly&&final.receiver&&proofs.length===1){
    const intent=intents[0]
    proofs[0].sendReceipt={...(final.ownWallet===true?{ownWallet:true}:{externalSend:true}),recipient:final.receiver,credit:final.total,
     network:chains[to],estimatedFee,maxDebit:String(BigInt(final.total)+BigInt(intent.maxFee))}
   }
   mark('recipient')
   stage='authorization'
   check(now()<expiresAt&&await authorize({owner,payment,digest:'0x'+digest.toString('hex'),revision:binding.revision,expiresAt})===true&&now()<expiresAt)
   mark('authorization')
   return {proofs,total:binding.total,expiresAt}
   }catch(error){
    if(!bankPayment)console.warn('[gateway] cash send stopped before dispatch',now()>=expiresAt?'expired':stage)
    throw error
   }
  },submit:async()=>{
   const beforeDeadline=now()<expiresAt
   if(!beforeDeadline&&(servicePayment||payment.startsWith('cash-send:')))return expiredBeforeDispatch
   check(beforeDeadline)
   mark('journal')
   const response=await request('https://gateway-api.circle.com/v1/transfer?enableForwarder=true',{
    method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000),
    headers:{'content-type':'application/json'},body:JSON.stringify(set?[{burnIntentSet:set.data.message,signature:batch[0].signature,contractSigner:true}]:batch)})
   if(timedWithdrawal){mark('gateway');console.info('[withdraw-dispatch-ms]',JSON.stringify(times))}
   if(bankPayment){mark('gateway');console.info('[bank-dispatch-ms]',JSON.stringify(times))}
   if(!bankPayment&&!response.ok)console.warn('[gateway] cash send provider status',response.status)
   if(response.ok&&sendOnly&&!bankPayment){
    // Keep only the fee summary. Never persist the attestation or signature.
    try{return (await response.json()).fees}catch{return}
   }
   if(bankPayment&&response.ok&&recordBankFee&&batch.length===1){
    // Receipt enrichment only. A missing response must never cause a second submission.
    try{
     const {fees}=await response.json()
     const intent=batch[0].burnIntent
     const part=fees?.perIntent?.[0]
     if(fees?.token==='USDC'&&Array.isArray(fees.perIntent)&&fees.perIntent.length===1&&part?.domain===intent.spec.sourceDomain&&
        part.transferSpecHash?.toLowerCase()===transferHash(intent.spec)&&typeof fees.total==='string'&&/^\d{1,15}(?:\.\d{1,6})?$/.test(fees.total)){
      const [whole,fraction='']=fees.total.split('.')
      const units=BigInt(whole+fraction.padEnd(6,'0'))
      if(units<=BigInt(intent.maxFee))await recordBankFee(String(units))
     }
    }catch{console.warn('[gateway] bank fee evidence unavailable')}
   }else await response.body?.cancel()
   check(response.ok)
  }})
 }
 return {prepare,confirm}
}

export {signing as gatewaySigning,verifySol as verifyGatewaySolana}
