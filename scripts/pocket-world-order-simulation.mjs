import {Connection, PublicKey} from '@solana/web3.js'
import {currentBitcoinMarket, inspectBitcoinOrder} from '../api/pocket/world-predictions.ts'

const rpc = new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', 'confirmed')
const market = await currentBitcoinMarket()
const usdc = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const associated = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
function ata(owner,mint,program) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(),program.toBuffer(),mint.toBuffer()],associated)[0]
}
const list = await fetch('https://api.world.xyz/api/v1/trades/by-market/'+encodeURIComponent(market.ticker)+'?limit=100',{headers:{'x-api-key':process.env.WORLD_API_KEY},redirect:'error',signal:AbortSignal.timeout(12000)})
if (!list.ok) throw Error('Market trades returned HTTP '+list.status)
const {trades} = await list.json()
const publicKeys = [...new Set(trades.filter(t=>t.kind==='swap').flatMap(t=>t.signers).filter(k=>!k.startsWith('Lander')))].slice(0,40).map(k=>new PublicKey(k))

const mintKeys = [usdc,new PublicKey(market.up),new PublicKey(market.down)]
const mintAccounts = await rpc.getMultipleAccountsInfo(mintKeys)
const units = acc => acc ? acc.data.readBigUInt64LE(64) : 0n
async function fundedWallet(candidates) {
  if (!candidates.length) return
  const funds = await rpc.getMultipleAccountsInfo(candidates.flatMap(k=>[k,ata(k,usdc,mintAccounts[0].owner)]))
  return candidates.find((key,i)=>PublicKey.isOnCurve(key.toBytes()) &&
    funds[2*i]?.owner.equals(PublicKey.default) && funds[2*i].lamports>=4000000 && units(funds[2*i+1])>=1000000n)
}
let wallet = await fundedWallet(publicKeys)
if (!wallet) {
  const recent = await rpc.getSignaturesForAddress(usdc,{limit:40})
  const signatures = recent.filter(row=>!row.err).map(row=>row.signature)
  for (let i=0;i<signatures.length && !wallet;i+=5) {
    const response = await fetch(rpc.rpcEndpoint, {method:'POST',headers:{'content-type':'application/json'},redirect:'error',signal:AbortSignal.timeout(12000),
      body:JSON.stringify(signatures.slice(i,i+5).map((sig,id)=>({jsonrpc:'2.0',id,method:'getTransaction',params:[sig,{encoding:'json',maxSupportedTransactionVersion:1,commitment:'confirmed'}]})))})
    if (!response.ok) throw Error('Public transaction lookup returned HTTP '+response.status)
    const txs = (await response.json()).map(row=>row.result)
    const owners = new Set(txs.flatMap(tx=>tx?.meta?.postTokenBalances??[]).filter(row=>row.mint===usdc.toBase58() && row.owner && BigInt(row.uiTokenAmount.amount)>=1000000n).map(row=>row.owner))
    wallet = await fundedWallet([...owners].slice(0,45).map(s=>new PublicKey(s)))
  }
}
if (!wallet) throw Error('No eligible funded wallet found in public sample.')
for (const [i,side] of ['up','down'].entries()) {
  const keys=[wallet,ata(wallet,usdc,mintAccounts[0].owner),ata(wallet,mintKeys[i+1],mintAccounts[i+1].owner)]
  let effects
  const order=await inspectBitcoinOrder(market,side,'1000000',wallet,async tx=>{
    const before=await rpc.getMultipleAccountsInfoAndContext(keys)
    // Use an RPC-local blockhash for this unsigned balance-effects simulation only.
    tx.message.recentBlockhash=(await rpc.getLatestBlockhash('confirmed')).blockhash
    const simulated=await rpc.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:false,commitment:'confirmed',minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses:keys.map(k=>k.toBase58())}})
    if(simulated.value.err) throw Error('Simulation failed: '+JSON.stringify(simulated.value.err))
    const after=simulated.value.accounts
    if(!after?.every(Boolean)||after.length!==3) throw Error('Missing simulated accounts')
    const balance=n=>Buffer.from(after[n].data[0],'base64').readBigUInt64LE(64)
    const fee=await rpc.getFeeForMessage(tx.message)
    effects={usdcDebit:String(units(before.value[1])-balance(1)),outcomeCredit:String(balance(2)-units(before.value[2])),walletLamportDebit:before.value[0].lamports-after[0].lamports,networkFeeLamports:fee.value,beforeSlot:before.context.slot,simulationSlot:simulated.context.slot}
  })
  console.log(JSON.stringify({side,...effects,minimum:order.minimumOutcomeUnits,exactDebit:effects.usdcDebit===order.inputUnits,minimumMet:BigInt(effects.outcomeCredit)>=BigInt(order.minimumOutcomeUnits)}))
}
