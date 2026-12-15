import {createContext,type ReactNode} from 'react'
import PocketBottomSheet from './PocketBottomSheet'

export const StockCashEntry=createContext(false)

export default function PocketCashEntrySheet({stocks=false,review=false,swipeEntry=false,dismissible,onClose,children}:{
  stocks?:boolean;swipeEntry?:boolean;review?:boolean;dismissible:boolean;onClose():void;children:ReactNode
}){
 const title=stocks?'Fund Stock Cash':'Add to cash balance'
 return <PocketBottomSheet title={title} dismissOnBackdrop={!stocks} swipeToClose={swipeEntry && dismissible} showCloseButton={!swipeEntry && dismissible} dismissible={dismissible} onClose={onClose}>
  {swipeEntry && dismissible && <button type="button" className="sr-only focus:not-sr-only" onClick={onClose}>Close cash entry</button>}
  <h2 className={review?'mb-3 text-center text-sm font-semibold':swipeEntry?'mb-3 text-center text-base font-semibold leading-[22px]':'mb-3 text-base font-semibold'}>{title}</h2>
  <StockCashEntry.Provider value={stocks}>{children}</StockCashEntry.Provider>
 </PocketBottomSheet>
}
