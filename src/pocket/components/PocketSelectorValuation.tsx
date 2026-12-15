import {createContext,useContext} from 'react'
import {formatPocketFiatAmount,type PocketDisplayCurrency} from '../lib/pocketDisplayCurrency'
type BalanceRead={network:string;symbol:string;address:string|null;status:string;quantity:number|null;valueUsd:number|null;observedAt:number}
type DisplaySnapshot={quantity:number;valueUsd:number|null;at:number}
type Wallets=Partial<Record<string,{address?:string;walletId?:string;updatedAt?:unknown}>>
export const CashDisplayContext=createContext<((network:string,asset:string)=>DisplaySnapshot|undefined)|null>(null)
const snapshots=new Map<string,DisplaySnapshot>()
function displayKey(owner:string,wallets:Wallets,network:string,symbol:string){
 const wallet=wallets[network]
 if(!owner||!wallet?.address)return
 return 'pocket:asset-display:v1:'+JSON.stringify([owner.trim().toLowerCase(),network,symbol,wallet.address,wallet.walletId,wallet.updatedAt])
}
export function lastAssetDisplay(owner:string,wallets:Wallets,network:string,symbol:string){
 const key=displayKey(owner,wallets,network,symbol)
 if(!key)return
 let row=snapshots.get(key)
 if(!row)try{row=JSON.parse(localStorage.getItem(key)||'null')}catch{return}
 if(!row||!Number.isFinite(row.quantity)||row.quantity<0||!Number.isSafeInteger(row.at)||row.at>Date.now()+5000||Date.now()-row.at>86400000)return
 if(row.valueUsd!==null&&(!Number.isFinite(row.valueUsd)||row.valueUsd<0))return
 return row
}
// Only validated wallet reads seed the selector. Never merge these into spendable rows.
export function saveAssetDisplays(owner:string,wallets:Wallets,rows:BalanceRead[]){
 for(const row of rows){
  const {network,symbol,quantity,valueUsd,observedAt:at}=row
  if(row.status!=='ok'||!row.address||row.address!==wallets[network]?.address||quantity==null||!Number.isFinite(quantity)||quantity<0||!Number.isSafeInteger(at)||at>Date.now()+5000)continue
  const key=displayKey(owner,wallets,network,symbol)
  if(!key)continue
  const prior=lastAssetDisplay(owner,wallets,network,symbol)
  if(prior&&prior.at>=at)continue
  const display={quantity,valueUsd:quantity===0?0:valueUsd,at}
  if(snapshots.size>=64)snapshots.delete(snapshots.keys().next().value!)
  snapshots.set(key,display)
  try{localStorage.setItem(key,JSON.stringify(display))}catch{}
 }
}
// Public unit prices only. Never store holdings or reuse estimates for payments.
const displayRates=new Map<string,{usd:number;at:number}>()
export function rememberSelectorRates(rows:ReadonlyArray<{network:string;symbol:string;quantity:number|null;valueUsd:number|null;observedAt:number;status:string}>){
 for(const row of rows){
  if(row.status!=='ok'||!row.quantity||!row.valueUsd||row.quantity<0||row.valueUsd<0||!Number.isFinite(row.observedAt))continue
  const usd=row.valueUsd/row.quantity,key=row.network+':'+row.symbol
  if(usd>0&&Number.isFinite(usd)&&row.observedAt>(displayRates.get(key)?.at??0)&&row.observedAt<=Date.now()+5000)
   displayRates.set(key,{usd,at:row.observedAt})
 }
}
export function recentSelectorValue(network:string,symbol:string,quantity:number,now=Date.now()){
 const rate=displayRates.get(network+':'+symbol)
 if(!rate||now-rate.at>=300000||now<rate.at-5000||!Number.isFinite(quantity)||quantity<=0)return
 const value=rate.usd*quantity
 return Number.isFinite(value)?value:undefined
}
export type SelectorValuation=(network:string,asset:string,quantity:number|string|null,valueUsd?:number|string|null,preferredCurrency?:boolean)=>string|undefined
export const PocketSelectorValuationContext=createContext<SelectorValuation|null>(null)
export const usePocketSelectorValuation=()=>useContext(PocketSelectorValuationContext)
/** The same asset keeps its display unit price across supported networks.
 * A zero destination holding must not erase a known incoming-asset estimate. */
export function selectorHoldingValue(rows:ReadonlyArray<{network:string;symbol:string;status:string;quantity:number|null;valueUsd:number|null}>,network:string,asset:string,amount:number){
 if(!Number.isFinite(amount)||amount<0)return
 if(amount===0)return 0
 const usable=(r:typeof rows[number])=>r.symbol===asset&&r.status==='ok'&&r.quantity!=null&&Number.isFinite(r.quantity)&&r.quantity>0&&r.valueUsd!=null&&Number.isFinite(r.valueUsd)&&r.valueUsd>0
 const row=rows.find(r=>r.network===network&&usable(r))??rows.find(usable)
 if(!row)return
 const value=amount*row.valueUsd!/row.quantity!
 return Number.isFinite(value)?value:undefined
}
export function selectorFiatEstimate(valueUsd:number|null|undefined,currency:PocketDisplayCurrency,fx?:{rate:number;expiresAt:number;stale?:boolean},now=Date.now(),displayRefreshGraceMs=0){
 if(valueUsd==null||!Number.isFinite(valueUsd)||valueUsd<0)return
 if(currency==='USDC')return '\u2248 '+formatPocketFiatAmount(valueUsd,'USD')
 if(!fx||fx.stale||fx.expiresAt+displayRefreshGraceMs<=now||!Number.isFinite(fx.rate)||fx.rate<=0)return
 const value=valueUsd*fx.rate
 if(!Number.isFinite(value))return
 return '\u2248 '+formatPocketFiatAmount(value,currency)
}
