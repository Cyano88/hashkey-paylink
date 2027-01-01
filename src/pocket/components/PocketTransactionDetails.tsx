import {MoneyText} from '../../components/MoneyText'
import PocketCashIcon from './PocketCashIcon'
import PocketNetworkMark from './PocketNetworkMark'
import {useEffect,useRef,useState,type ReactNode} from 'react'
import {copyToClipboard} from '../../lib/utils'
import PocketCopyToast from './PocketCopyToast'
import PocketBankLogo from './PocketBankLogo'

import {pocketNetworkId,pocketBridgeNetworkLabel} from '../lib/pocketBridgeNetworks'
function detailLabel(label:string){
 const match=/^(From|To) (.+)$/i.exec(label),network=match&&pocketNetworkId(match[2])
 return network?<span className="inline-flex items-center gap-2"><PocketNetworkMark network={network} inline/>{match[1]} {pocketBridgeNetworkLabel(network)}</span>:label
}
function detailValue(label:string,value:ReactNode){
 if(value==='Cash balance')return <span className="inline-flex items-center justify-end gap-2"><PocketCashIcon className="h-4 w-4 shrink-0"/><span>Cash balance</span></span>
 const network=typeof value==='string'&&/^(network|from|to|source|destination|source network|destination network|refund network)$/i.test(label.trim())?pocketNetworkId(value):undefined
 if(network)return <span className="inline-flex max-w-full items-center justify-end gap-2 align-middle"><PocketNetworkMark network={network} inline/><span><MoneyText>{pocketBridgeNetworkLabel(network)}</MoneyText></span></span>

 if(typeof value==='string'&&/^(bank|destination bank)$/i.test(label.trim()))return <span className="inline-flex max-w-full items-center justify-end gap-2 align-middle"><PocketBankLogo name={value} size="selector"/><span className="min-w-0 break-words"><MoneyText>{value}</MoneyText></span></span>
 return <MoneyText>{value}</MoneyText>
}

function TransactionId({value,label='Transaction ID'}:{value:string;label?:string}){
 const [copied,setCopied]=useState(false),timer=useRef<ReturnType<typeof setTimeout>>()
 useEffect(()=>()=>clearTimeout(timer.current),[])
 return <><button type="button" aria-label={'Copy '+label.toLowerCase()} title={value} className="-my-1 min-h-8 py-1 text-right font-semibold tabular-nums   " onClick={async()=>{try{await copyToClipboard(value);clearTimeout(timer.current);setCopied(true);timer.current=setTimeout(()=>setCopied(false),1500)}catch{setCopied(false)}}}>{value.slice(0,10)}…{value.slice(-8)}</button>{copied&&<PocketCopyToast message={label+' copied'}/>}</>
}

export default function PocketTransactionDetails({ rows, compact = false }: { rows: Array<[string, ReactNode]>; compact?: boolean|'exchange' }) {
  if (!rows.length) return null
  return <dl data-pocket-transaction-details className={`${compact==='exchange'?'space-y-2 p-3':compact ? 'mb-4 space-y-3 p-3' : 'mb-5 space-y-4 p-4'} rounded-xl border border-gray-100 bg-gray-50 text-xs dark:border-[#262626] dark:bg-[#171717]`}>
    {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-4"><dt className="text-gray-500 dark:text-gray-400">{detailLabel(label)}</dt><dd className="min-w-0 max-w-[65%] break-words text-right font-semibold [overflow-wrap:anywhere]">{/^(transaction|transaction id|txid|reference|refund transaction)$/i.test(label.trim())&&typeof value==='string'&&value.length>24?<TransactionId key={value} value={value} label={label==='Reference'?'Reference':'Transaction ID'}/>:detailValue(label,value)}</dd></div>)}
  </dl>
}
