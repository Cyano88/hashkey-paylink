export function bankTransfersEnabled(owner:string):boolean
export function bankCashAvailable(owner:string):Promise<boolean>
export function bankSnapshot(order:unknown):Record<string,string>
export function includeBankReview(owner:string,order:{intentId:string},source:unknown):Promise<unknown>
export function directAction(owner:string,body:Record<string,unknown>):Promise<Record<string,unknown>>
export function reconcileDirect(owner:string,id:string):Promise<{state:string;amountReturned?:string}>

export function bankCashAvailability(owner:string):Promise<{enabled:boolean;reason?:string}>
