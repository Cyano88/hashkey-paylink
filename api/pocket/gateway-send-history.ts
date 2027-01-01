import {formatUnits} from 'viem'
import {queryDurablePostgres} from '../render-durable-store.js'
import {isPocketActivityRow,type PocketActivityRow} from '../../src/pocket/lib/pocketSchemas.js'

type Entry={own?:string;external?:string;payment:string;ts:string;total:string;network:string;recipient:string|null;tx:string|null;fee?:string;actual?:string;maximum?:string}

// Gateway mints to the recipient. The sender's usual wallet history has no
// outgoing transfer to index. Only project dispatched sends for this owner.
export async function cashSendHistory(owner:string,read=async (sql:string,args:string[])=>
  (await queryDurablePostgres<Entry>(sql,args)).rows,recentOnly=false):Promise<PocketActivityRow[]> {
  if(!owner)return []
  const entries=await read(`SELECT payment, extract(epoch FROM dispatched)*1000 AS ts,total::text,
    CASE coalesce(proofs->0->>'destinationDomain','6')
      WHEN '5' THEN 'solana' WHEN '26' THEN 'arc' WHEN '6' THEN 'base' END AS network,
    coalesce(proofs->0->'sendReceipt'->>'recipient',
      CASE WHEN proofs->0->>'destinationDomain' IS DISTINCT FROM '5' THEN proofs->0->>'recipient' END) AS recipient,
    proofs->0->'sendReceipt'->>'ownWallet' AS own,proofs->0->'sendReceipt'->>'externalSend' AS external,
    proofs->0->'sendReceipt'->>'estimatedFee' AS fee,
    proofs->0->'sendReceipt'->>'actualFee' AS actual,
    proofs->0->'sendReceipt'->>'maxDebit' AS maximum,transactions->>0 AS tx
    FROM pocket_gateway_multi_v1
    WHERE owner=$1 AND payment LIKE 'cash-send:%' AND dispatched IS NOT NULL
    ${recentOnly?"AND dispatched >= now()-interval '24 hours'":""}
    ORDER BY dispatched DESC LIMIT 500`,[owner])
  const rows:PocketActivityRow[]=[]
  for(const {own,external,payment,ts,total,network,recipient,tx,fee,actual,maximum} of entries){
    if(!/^cash-send:[a-f0-9-]{36}$/.test(payment)||!['base','arc','solana'].includes(network)||!/^\d{1,16}$/.test(total)||BigInt(total)<=0n)continue
    // Push jobs need explicit server classification. Legacy rows remain in Activity.
    if(recentOnly&&own!=='true'&&external!=='true')continue
    const id=payment.slice('cash-send:'.length)
    const row:PocketActivityRow={
      eventId:'pocket-native-send:'+id,providerReference:payment,txHash:tx||'',chain:network,
      payer:'Pocket Cash',...(recipient?{recipient}:{}),memo:'Sent from Pocket Cash',
      amount:formatUnits(BigInt(total),6),assetSymbol:'USDC',ts:Math.floor(Number(ts)),
      source:'wallet-withdrawal',direction:'out',settlementType:'wallet_transfer',
      paycrestStatus:tx?'completed':'processing',activityLabel:own==='true'?'Cash withdrawal':'Sent',contextLabel:'Pocket Cash'
    }
    if(fee&&maximum&&/^\d{1,18}$/.test(fee)&&/^\d{1,18}$/.test(maximum)&&BigInt(total)+BigInt(fee)<=BigInt(maximum)){
      Object.assign(row,{feeAmount:formatUnits(BigInt(fee),6),feeAsset:'USDC',cashMaxDebit:formatUnits(BigInt(maximum),6)})
    }
    if(tx&&actual&&maximum&&/^\d{1,18}$/.test(actual)&&/^\d{1,18}$/.test(maximum)&&BigInt(total)+BigInt(actual)<=BigInt(maximum)){
      Object.assign(row,{feeAmount:formatUnits(BigInt(actual),6),feeAsset:'USDC',cashDebited:formatUnits(BigInt(total)+BigInt(actual),6)})
    }
    if(isPocketActivityRow(row))rows.push(row)
  }
  return rows
}

