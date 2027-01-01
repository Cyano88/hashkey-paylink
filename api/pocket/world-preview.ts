import {yearContract,yearSeries} from './year-contract.js'
import {Connection, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction} from '@solana/web3.js'
import type {Request, Response} from 'express'
import {nextPulse} from './market-pulse-stream.js'
import {marketTape} from './market-tape.js'
import {marketPulse} from './market-pulse.js'
import {verifiedPrivyUser} from '../privy-circle-link.js'
import {listCirclePocketActions} from '../circle-pocket-action-journal.js'
import {reconcileWorldCashWithdrawalRecord} from './world-cash-withdrawal.js'
import {reconcileWorldOrder} from './world-prediction-reconciliation.js'
import {yearBoard,equityHistory,displayBitcoinMarket, predictionBoard, cryptoMarketBoard, worldRecentActivity, worldOpenPositionValue, worldSpotSeries, currentBitcoinMarket, inspectBitcoinOrder} from './world-predictions.js'

const worldWithdrawalReconcileAt=new Map<string,number>()

export async function worldPreview(query: Request['query']) {
  const series=query.series??'WXBTC60M'
  if(typeof series!=='string')throw Object.assign(Error('Invalid market.'),{status:400})
  const displayOnly=query.view==='detail'&&query.side===undefined&&query.units===undefined&&query.ticker===undefined
  const selected=displayOnly?query.contract:query.ticker
  const ticker=typeof selected==='string'?selected:undefined
  const market = displayOnly ? await displayBitcoinMarket(series,ticker) : await currentBitcoinMarket(series,ticker)
  if (query.side === undefined && query.units === undefined && query.ticker === undefined) {
    return {...(displayOnly&&"paused" in market?{paused:true}:{}),opensAt:market.opensAt, yesAsk:market.yesAsk,noAsk:market.noAsk,points:displayOnly&&(yearSeries(series)||/^WX(ANT|NVDA)5M$/.test(series))?await equityHistory(market):[], ticker: market.ticker, title: market.title, closesAt: market.closesAt, target: market.target, rules: market.rules}
  }
  if (query.ticker !== market.ticker) throw Object.assign(Error('This market closed. Open the next market.'), {status:409})
  if ((query.side !== 'up' && query.side !== 'down') || typeof query.units !== 'string' || !/^[1-9][0-9]{0,14}$/.test(query.units)) {
    throw Object.assign(Error('Enter a valid prediction amount and choose a side.'), {status:400})
  }
  if(yearSeries(series)&&!(query.side==='up'?market.yesAsk:market.noAsk))throw Object.assign(Error('No offer for this outcome.'),{status:422,code:'route_not_found'})
  let wallet: PublicKey | undefined
  if(query.wallet!==undefined){
    try { wallet=new PublicKey(String(query.wallet)) }
    catch { throw Object.assign(Error('Invalid wallet.'),{status:400}) }
  }
  let feeLamports: number|null=null
  let fundingLamports: number|null=null
  let shortfallLamports:number|undefined
  let needsSol=false
  const rpc=new Connection(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com','confirmed')
  const missingPayer=wallet ? (await rpc.getBalance(wallet).catch(()=>null))===0 : false
  const quote = await inspectBitcoinOrder(market, query.side, query.units, wallet, async order=>{
    try {
      // The local simulation may need a fresh blockhash. Preserve World's exact signing bytes.
      const tx=VersionedTransaction.deserialize(order.serialize())
      const mint=new PublicKey(market[query.side as 'up'|'down'])
      const mintInfo=await rpc.getAccountInfo(mint)
      if(!mintInfo)return
      const [account]=PublicKey.findProgramAddressSync([wallet!.toBuffer(),mintInfo.owner.toBuffer(),mint.toBuffer()],new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'))
      const before=await rpc.getMultipleAccountsInfoAndContext([wallet!,account])
      tx.message.recentBlockhash=(await rpc.getLatestBlockhash('finalized')).blockhash
      feeLamports=(await rpc.getFeeForMessage(tx.message)).value
      const walletFunds=before.value[0]?.lamports??0
      needsSol=feeLamports!==null && walletFunds<feeLamports
      let simulation=tx
      let openingBalance=walletFunds
      let walletPaysFee=true
      if(needsSol){
        // Read-only counterfactual: give the wallet SOL in the simulation. The original
        // wallet-specific order and its network fee remain the basis of the preview.
        const [identity]=await rpc.getSlotLeaders(before.context.slot,1)
        const payer=new PublicKey(identity)
        const tables=await Promise.all(tx.message.addressTableLookups.map(async ({accountKey})=>{
          const table=await rpc.getAddressLookupTable(accountKey)
          if(!table.value)throw Error('Lookup table unavailable.')
          return table.value
        }))
        const original=TransactionMessage.decompile(tx.message,{addressLookupTableAccounts:tables})
        if(tx.message.getAccountKeys({addressLookupTableAccounts:tables}).keySegments().flat().some(key=>key.equals(payer)))return
        const credit=10000000
        simulation=new VersionedTransaction(new TransactionMessage({
          payerKey:payer,recentBlockhash:tx.message.recentBlockhash,
          instructions:[SystemProgram.transfer({fromPubkey:payer,toPubkey:wallet!,lamports:credit}),...original.instructions]
        }).compileToV0Message(tables))
        openingBalance+=credit
        walletPaysFee=false
      }
      const estimate=await rpc.simulateTransaction(simulation,{sigVerify:false,replaceRecentBlockhash:true,commitment:'confirmed',minContextSlot:before.context.slot,accounts:{encoding:'base64',addresses:[wallet!.toBase58(),account.toBase58()]}})
      const after=estimate.value.accounts
      if(estimate.value.err||feeLamports===null||!after?.[0]||!after[1])return
      const funding=after[1].lamports-(before.value[1]?.lamports??0)
      if(funding>=0 && openingBalance-after[0].lamports===(walletPaysFee?feeLamports:0)+funding){
        fundingLamports=funding
        shortfallLamports=Math.max(0,feeLamports+funding-walletFunds)
        needsSol=shortfallLamports>0
      }
    } catch { /* A quote remains useful when its SOL estimate is unavailable. */ }
  }, missingPayer ? 150 : 0, 'buy', query.payment==='CASH'?'CASH':'USDC')
  return {inputMint:quote.inputMint,side:quote.side,inputUnits:quote.inputUnits,outcomeUnits:quote.outcomeUnits,
    minimumOutcomeUnits:quote.minimumOutcomeUnits,ticker:market.ticker,closesAt:market.closesAt,feeLamports,fundingLamports,needsSol,shortfallLamports}
}

export default async function worldPreviewHandler(req: Request,res: Response) {
  res.setHeader('Cache-Control','private, no-store')
  try {
    const owner = await verifiedPrivyUser(req)
    if(req.method==='GET'&&req.query.view==='pulse-next')return nextPulse(req.query.asset,req.query.after,owner.userId,res)
    if(req.query.view==='pulse'){
      try{return res.json(await marketPulse(req.query.asset))}
      catch(error){return res.status((error as {status?:number}).status===400?400:503).json({error:'Market pulse unavailable.'})}
    }
    if(req.method==='GET'&&req.query.view==='tape')return res.json({quotes:await marketTape()})
    if(req.method==='GET'&&req.query.view==='long')return res.json(await yearBoard())
    if(req.query.view==='markets')return res.json(req.query.equities==='2'?await predictionBoard(true):req.query.equities==='1'?await predictionBoard():await cryptoMarketBoard())
    if(req.query.view==='spot'){
      const asset=req.query.asset,open=Number(req.query.open),close=Number(req.query.close)
      if(typeof asset!=='string'||!Number.isSafeInteger(open)||!Number.isSafeInteger(close))return res.sendStatus(400)
      return res.json(await worldSpotSeries(asset,open,close))
    }
    if(req.query.view==='positions'||req.query.view==='activity'){
      const wallet=req.query.wallet
      if(typeof wallet!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))return res.sendStatus(400)
      const orders=await listCirclePocketActions(owner.userId,500,'wallet.world-order')
      if(req.query.view==='activity'){
        const [history,initialWithdrawals]=await Promise.all([worldRecentActivity(wallet,orders),listCirclePocketActions(owner.userId,100,'wallet.world-cash-withdrawal')])
        const walletKey=new PublicKey(wallet).toBase58()
        const knownHashes=new Set(history.items.map((item:any)=>String(item.txHash||'').toLowerCase()).filter(Boolean))
        // Backfill only the newest legacy failure, with a five-minute retry floor.
        // Successful enrichment persists, so normal activity refreshes do no RPC read.
        const legacyFailure=orders.filter(record=>record.action==='wallet.world-order'&&record.status==='failed'&&record.metadata?.network==='solana'&&record.metadata.walletAddress===walletKey&&record.metadata.txHash&&(!record.metadata.failureReason||!record.metadata.actualFeeLamports)&&(!Number(record.metadata.failureDetailsCheckedAt)||Date.now()-Number(record.metadata.failureDetailsCheckedAt)>=300_000)).sort((a,b)=>b.createdAt-a.createdAt)[0]
        let legacyFailureDetails:{failureReason?:string;actualFeeLamports?:string}|undefined
        if(legacyFailure){try{const result=await reconcileWorldOrder(legacyFailure);legacyFailureDetails={failureReason:'failureReason' in result?result.failureReason:undefined,actualFeeLamports:'actualFeeLamports' in result?result.actualFeeLamports:undefined}}catch{ /* Activity remains available if fee enrichment is temporarily unavailable. */ }}
        // World does not index reverted swaps as market activity. Keep signed,
        // on-chain failed attempts visible in Pocket without counting them as volume.
        const failedOrders=orders.filter(record=>record.action==='wallet.world-order'&&record.status==='failed'&&record.metadata?.network==='solana'&&record.metadata.walletAddress===walletKey&&Boolean(record.metadata.txHash))
          .filter(record=>!knownHashes.has(String(record.metadata?.txHash||'').toLowerCase()))
          .map(record=>{
            const m=record.metadata||{},ticker=m.ticker||'',assetCode=/^WX(ANT|NVDA|ZEC|BTC|ETH|SOL|XRP|HYPE)/.exec(ticker)?.[1]||'BTC'
            const names:Record<string,string>={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',XRP:'XRP',NVDA:'NVIDIA',ZEC:'Zcash',ANT:'Anthropic',HYPE:'Hyperliquid'}
            const inputUnits=/^\d+$/.test(m.amount||'')?BigInt(m.amount):0n
            // Only show a fee confirmed from the failed transaction. feeLamports is
            // the quote estimate and must not be presented as the amount charged.
            const isEnriched=legacyFailure?.id===record.id
            const feeLamports=Number(m.actualFeeLamports||(isEnriched?legacyFailureDetails?.actualFeeLamports:undefined)||0)
            return {paymentAsset:m.assetSymbol==='CASH'?'CASH':'USDC',id:'failed-order:'+record.id,title:yearContract(ticker)?yearContract(ticker)!.label+' '+(m.side==='up'?'Yes':'No'):names[assetCode]+' '+(m.side==='up'?'Up':'Down'),ticker,side:(m.direction==='sell'?'sell':'buy')+'_'+(m.side==='up'?'yes':'no'),outcome:m.side==='up'?'up':'down',kind:m.direction==='sell'?'sell':'buy',status:'failed',usd:null,amount:inputUnits>0n?String(Number(inputUnits)/1e6):undefined,time:Math.floor(record.createdAt/1000),chain:'solana',txHash:m.txHash,feeAmount:Number.isSafeInteger(feeLamports)&&feeLamports>0?(feeLamports/1e9).toFixed(9):undefined,feeAsset:'SOL',failureReason:m.failureReason||(isEnriched?legacyFailureDetails?.failureReason:undefined)||'unknown_failure'}
          })
        let withdrawals=initialWithdrawals
        const pending=withdrawals.find(record=>record.metadata?.walletAddress===wallet&&record.status==='submitted'&&typeof record.metadata?.txHash==='string')
        if(pending){
          const now=Date.now(),last=worldWithdrawalReconcileAt.get(pending.id)||0
          if(now-last>=20_000){
            worldWithdrawalReconcileAt.set(pending.id,now)
            if(worldWithdrawalReconcileAt.size>256)worldWithdrawalReconcileAt.delete(worldWithdrawalReconcileAt.keys().next().value!)
            try{
              await reconcileWorldCashWithdrawalRecord(pending)
              withdrawals=await listCirclePocketActions(owner.userId,100,'wallet.world-cash-withdrawal')
            }catch(error){console.warn('[world-cash-withdrawal] activity reconciliation failed',{recordId:pending.id,reason:error instanceof Error?error.message:'unknown'})}
          }
        }
        const cashRows=withdrawals.filter(record=>record.metadata?.walletAddress===wallet&&record.status!=='cancelled'&&(Boolean(record.metadata?.txHash)||Boolean(record.metadata?.signedTransaction))).map(record=>{
          const amountUnits=String(record.metadata?.amount||''),outputUnits=String(record.metadata?.amountOut||'')
          const inputAmount=/^\d+$/.test(amountUnits)?String(Number(amountUnits)/1e6):undefined
          const receivedAmount=record.status==='completed'&&/^\d+$/.test(outputUnits)?String(Number(outputUnits)/1e6):undefined
          const feeLamports=Number(record.metadata?.feeLamports||0)+Number(record.metadata?.fundingLamports||0)
          if(record.metadata?.cashFlow==='deposit')return {id:'deposit:'+record.id,title:'World cash deposit',ticker:'USDC',side:'deposit',kind:'deposit' as const,status:record.status,usd:Number(inputAmount),time:Math.floor(record.createdAt/1000),amount:inputAmount,receivedAmount,destinationAsset:'CASH',destination:'World balance',chain:'solana',txHash:record.metadata.txHash,feeAmount:Number.isFinite(feeLamports)&&feeLamports>0?(feeLamports/1e9).toFixed(8):undefined,feeAsset:'SOL',contextLabel:'World cash deposit',activityLabel:'World cash deposit'}
          return {id:'withdrawal:'+record.id,title:'Cash withdrawal',ticker:'USDC',side:'withdraw',kind:'withdraw' as const,status:record.status,usd:receivedAmount?Number(receivedAmount):null,time:Math.floor(record.createdAt/1000),amount:inputAmount,receivedAmount,destinationAsset:'USDC',destination:'Pocket Solana wallet',chain:'solana',txHash:typeof record.metadata?.txHash==='string'?record.metadata.txHash:undefined,feeAmount:Number.isFinite(feeLamports)&&feeLamports>0?(feeLamports/1e9).toFixed(8):undefined,feeAsset:'SOL',contextLabel:'Prediction cash withdrawal',activityLabel:'Prediction cash withdrawal'}
        })
        return res.json({...history,items:[...cashRows,...failedOrders,...history.items.map(item=>({...item,paymentAsset:item.kind==='buy'&&orders.some(o=>o.metadata?.txHash===item.txHash&&item.txHash&&o.metadata?.assetSymbol==='CASH')?'CASH':'USDC'}))].sort((a,b)=>(b.time||0)-(a.time||0))})
      }
      return res.json(await worldOpenPositionValue(wallet,orders))
    }
    return res.json(await worldPreview(req.query))
  } catch(e) {
    const status = Number((e as {status?:number}).status)
    const detail = e instanceof Error ? e.message : 'Unknown preview error'
    console.warn('Pocket World preview failed', detail.replace(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g,'[address]'))
    const code=(e as {code?:string}).code
    if(status===422&&(code==='amount_too_small'||code==='route_not_found'))return res.status(422).json({code})
    return res.status([400,401,403,409].includes(status)?status:503).json({error:status===409?'Market closed.':status===400?'Invalid preview.':'Preview unavailable.'})
  }
}
