/** Cash is a view of the existing Base USDC holding, never an extra balance. */
export const pocketCashEnabled = import.meta.env?.VITE_POCKET_CASH === 'true'
export function pocketCashBalance(rows: readonly {key:string;balance?:number;known?:boolean;stale?:boolean}[], authenticated=true, mode:'spend'|'display'='spend') {
  if (!authenticated) return {amount:0,known:true}
  const row=rows.find(value=>value.key==='base')
  // Home may retain the same wallet-bound snapshot as the total. Payment flows
  // keep the default fresh-only check; display data never authorizes spending.
  const known=Boolean(row?.known&&(mode==='display'||!row.stale)&&typeof row.balance==='number'&&Number.isFinite(row.balance)&&row.balance>=0)
  return {amount:known?row!.balance!:null,known}
}
