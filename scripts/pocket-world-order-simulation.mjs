import {Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction} from '@solana/web3.js'
import {currentBitcoinMarket, inspectBitcoinOrder} from '../api/pocket/world-predictions.ts'

const rpc = new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', 'confirmed')
const market = await currentBitcoinMarket(process.argv[2] || 'WXBTC60M')
const usdc = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
const associated = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
function ata(owner,mint,program) {
  return PublicKey.findProgramAddressSync([owner.toBuffer(),program.toBuffer(),mint.toBuffer()],associated)[0]
}
const mintKeys = [usdc,new PublicKey(market.up),new PublicKey(market.down)]
const mintAccounts = await rpc.getMultipleAccountsInfo(mintKeys)
const units = acc => acc ? acc.data.readBigUInt64LE(64) : 0n
async function fundedWallet(candidates, minimumLamports=4000000) {
  if (!candidates.length) return
  const funds = await rpc.getMultipleAccountsInfo(candidates.flatMap(k=>[k,ata(k,usdc,mintAccounts[0].owner)]))
  return candidates.find((key,i)=>PublicKey.isOnCurve(key.toBytes()) &&
    funds[2*i]?.owner.equals(PublicKey.default) && funds[2*i].lamports>=minimumLamports && units(funds[2*i+1])>=1000000n)
}
const existingOnly=process.argv.includes('--existing-only')
async function sampleWallet(){
  const list = await fetch('https://api.world.xyz/api/v1/trades/by-market/'+encodeURIComponent(market.ticker)+'?limit=100',{headers:{'x-api-key':process.env.WORLD_API_KEY},redirect:'error',signal:AbortSignal.timeout(12000)})
  if (!list.ok) throw Error('Market trades returned HTTP '+list.status)
  const {trades} = await list.json()
  const publicKeys = [...new Set(trades.filter(t=>t.kind==='swap').flatMap(t=>t.signers).filter(k=>!k.startsWith('Lander')))].slice(0,40).map(k=>new PublicKey(k))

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
  return wallet
}
const sample=existingOnly?undefined:await sampleWallet()
for (const [i,side] of ['up','down'].entries()) {
  let existingHolder
  try {
    const {value:largest}=await rpc.getTokenLargestAccounts(mintKeys[i+1])
    const addresses=largest.map(row=>row.address)
    const holders=addresses.length?await rpc.getMultipleAccountsInfo(addresses):[]
    const candidates=holders.flatMap((account,index)=>{
      if(!account||account.data.length<165)return []
      const owner=new PublicKey(account.data.subarray(32,64))
      return PublicKey.isOnCurve(owner.toBytes()) && ata(owner,mintKeys[i+1],mintAccounts[i+1].owner).equals(addresses[index])?[owner]:[]
    })
    for(let n=0;n<candidates.length&&!existingHolder;n+=45) existingHolder=await fundedWallet(candidates.slice(n,n+45),100000)
    console.log(JSON.stringify({side,outcomeAccountsChecked:candidates.length,fundedHolder:Boolean(existingHolder)}))
  } catch(error) {
    console.log('Existing holder lookup unavailable:',error.code??error.name)
  }
  const wallets=sample?[sample]:[]
  if(existingHolder && !wallets.some(k=>k.equals(existingHolder))) wallets.push(existingHolder)
  for(const wallet of wallets){
    const keys=[wallet,ata(wallet,usdc,mintAccounts[0].owner),ata(wallet,mintKeys[i+1],mintAccounts[i+1].owner)]
    let effects
    const order=await inspectBitcoinOrder(market,side,'1000000',wallet,async tx=>{
      const tables=await Promise.all(tx.message.addressTableLookups.map(async lookup=>{
        const result=await rpc.getAddressLookupTable(lookup.accountKey)
        if(!result.value) throw Error('Missing World lookup table.')
        return result.value
      }))
      const resolved=tx.message.getAccountKeys({addressLookupTableAccounts:tables})
      for(let index=0;index<resolved.length;index++){
        const key=resolved.get(index)
        if(tx.message.isAccountWritable(index)&&!keys.some(existing=>existing.equals(key))) keys.push(key)
      }
      const before=await rpc.getMultipleAccountsInfoAndContext(keys)
      // Use an RPC-local blockhash for this unsigned balance-effects simulation only.
      tx.message.recentBlockhash=(await rpc.getLatestBlockhash('finalized')).blockhash
      let setupOnlyLamports
      if(process.argv.includes('--compare-setup') && !before.value[2]){
        const setup=new TransactionInstruction({
          programId:associated, data:Buffer.from([1]),
          keys:[wallet,keys[2],wallet,mintKeys[i+1],PublicKey.default,mintAccounts[i+1].owner]
            .map((pubkey,n)=>({pubkey,isSigner:n===0,isWritable:n<=1}))
        })
        const original=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:tables})
        const compile=instructions=>new VersionedTransaction(new TransactionMessage({
          payerKey:wallet,recentBlockhash:original.recentBlockhash,instructions
        }).compileToV0Message(tables))
        const baseline=await rpc.simulateTransaction(compile([setup]),{sigVerify:false,commitment:'confirmed',minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses:[keys[2].toBase58()]}})
        if(baseline.value.err || !baseline.value.accounts?.[0])throw Error('Outcome account setup simulation failed.')
        setupOnlyLamports=baseline.value.accounts[0].lamports
        tx=compile([setup,...original.instructions])
      }
      const simulated=await rpc.simulateTransaction(tx,{sigVerify:false,replaceRecentBlockhash:false,commitment:'confirmed',minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses:keys.map(k=>k.toBase58())}})
      if(simulated.value.err) throw Error('Simulation failed: '+JSON.stringify(simulated.value.err))
      const after=simulated.value.accounts
      if(!after||after.length!==keys.length||!after.slice(0,3).every(Boolean)) throw Error('Missing simulated accounts')
      const balance=n=>Buffer.from(after[n].data[0],'base64').readBigUInt64LE(64)
      const fee=await rpc.getFeeForMessage(tx.message)
      const changes=keys.slice(1).flatMap((key,index)=>{
        const n=index+1
        const delta=(after[n]?.lamports??0)-(before.value[n]?.lamports??0)
        if(!delta)return []
        return [{account:n===2?'wallet outcome account':n===1?'wallet USDC account':key.toBase58(),delta,created:!before.value[n],bytes:after[n]?Buffer.from(after[n].data[0],'base64').length:0}]
      })
      const outcomeRent=await rpc.getMinimumBalanceForRentExemption(Buffer.from(after[2].data[0],'base64').length)
      effects={outcomeAlreadyExisted:Boolean(before.value[2]),outcomeRent,changes,usdcDebit:String(units(before.value[1])-balance(1)),outcomeCredit:String(balance(2)-units(before.value[2])),walletLamportDebit:before.value[0].lamports-after[0].lamports,networkFeeLamports:fee.value,beforeSlot:before.context.slot,simulationSlot:simulated.context.slot}
      if(setupOnlyLamports!==undefined && fee.value!==null){
        effects.controlledSetup={setupOnlyLamports,additionalOutcomeFunding:after[2].lamports-setupOnlyLamports,
          unexplainedWalletDebit:effects.walletLamportDebit-fee.value-after[2].lamports}
      }
    })
    console.log(JSON.stringify({side,...effects,minimum:order.minimumOutcomeUnits,exactDebit:effects.usdcDebit===order.inputUnits,minimumMet:BigInt(effects.outcomeCredit)>=BigInt(order.minimumOutcomeUnits)}))
  }
}
