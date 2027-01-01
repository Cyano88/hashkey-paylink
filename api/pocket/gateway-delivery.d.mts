export function transferHash(spec:Record<string,unknown>):string
export function scanDelivery(row:Record<string,unknown>,base:unknown):Promise<{tx?:string;cursor?:bigint}>
export function scanUnifiedDelivery(rows:Record<string,unknown>[],total:string,base:unknown):Promise<{state:'checking'|'funded';transactions?:string[];cursors?:Record<string,string>}>
