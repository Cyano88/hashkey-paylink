import {createContext,useContext,useEffect} from 'react'
export type PocketExchangeCancel=()=>Promise<unknown>|unknown
export const PocketExchangeCancelContext=createContext<{register(cancel:PocketExchangeCancel):()=>void}|null>(null)
/** Let an enclosing Add Cash sheet use the same cancellation as its child. */
export function usePocketExchangeCancel(cancel:PocketExchangeCancel){
 const parent=useContext(PocketExchangeCancelContext)
 useEffect(()=>parent?.register(cancel),[parent,cancel])
}
