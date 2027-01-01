import PocketStockNetwork from './PocketStockNetwork'
import { TrendingUp } from './PocketIcons'
import type {ReactNode} from 'react'
import PocketTransactionSheet from './PocketTransactionSheet'
import {WorldReceiptUnits,worldReceiptDate} from './PocketWorldReceipt'
import {pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'

type Props={
 state:'pending'|'successful'|'failed'|'reversed';notSent:boolean;amount:string;asset:string;source:string
 received?:string;refundAmount:string;refundAsset:string;refundNetwork:string;reference:string;transaction?:string;receiptOnly?:boolean
 createdAt:number;fee?:string
 reason?:string;onDone():void
}
export default function PocketStockFundingResult(p:Props){
 const refunded=p.state==='reversed'
 const done=p.state==='successful'&&Boolean(p.received)
 const pending=p.state==='pending'||(p.state==='successful'&&!done)
 const label=done?'Stock Cash added':pending?'Checking delivery':refunded?'Funding refunded':p.notSent?'Funding not sent':'Funding failed'
 const actual=done?<WorldReceiptUnits amount={p.received!} symbol="USDC"/>:
   refunded&&p.refundAmount&&p.refundAsset?<WorldReceiptUnits amount={p.refundAmount} symbol={p.refundAsset}/>:undefined
 const rows:Array<[string,ReactNode]>=done?[]:[['Status',label]]
 if(p.source)rows.push(['From',pocketBridgeNetworkLabel(p.source)])
 if(p.amount&&!pending)rows.push([done?'Paid with':refunded?'Original amount':'Requested',<WorldReceiptUnits amount={p.amount} symbol={p.asset}/>])
 rows.push(['To','X Layer'])
 if(done&&p.fee&&Number(p.fee)>0)rows.push(['Est. fee',<WorldReceiptUnits fee amount={p.fee} symbol={p.asset}/>])
 if(refunded&&p.refundNetwork)rows.push(['Refund network',pocketBridgeNetworkLabel(p.refundNetwork)])
 if(p.createdAt>0)rows.push(['Date',worldReceiptDate(p.createdAt)])
 if(p.transaction)rows.push(['Transaction',<span className="tabular-nums">{p.transaction.length>22?p.transaction.slice(0,10)+'…'+p.transaction.slice(-8):p.transaction}</span>])
 const detail=pending?'You can close this sheet. Track progress in Activity.':
   p.notSent?p.reason||'No transfer was submitted.':p.state==='failed'?'Check Activity for the transfer status before trying again.':undefined
 return <PocketTransactionSheet predictSuccess receiptOnly={p.receiptOnly} successHaptic={!p.receiptOnly} title="Stock Cash" state={pending?'pending':p.state} statusLabel={label}
   headerIcon={<TrendingUp/>} detailsHeroIcon={<TrendingUp className="h-14 w-14"/>} footer={done?<PocketStockNetwork/>:undefined}
   amountContent={actual} detailsAmountContent={pending&&p.amount?<span className="inline-flex items-center gap-2"><span className="text-sm font-medium">Requested</span><WorldReceiptUnits amount={p.amount} symbol={p.asset}/></span>:actual} detail={detail} detailsReceipt detailsRows={rows} detailsDoneLabel="Done" onDone={p.onDone}/>
}
