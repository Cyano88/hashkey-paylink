export function pilotOwner(owner:string):boolean
export function bankPilotAllowed(owner:string):Promise<boolean>
export function bankSnapshot(order:unknown):Record<string,string>
export function directAction(owner:string,body:Record<string,unknown>):Promise<Record<string,unknown>>
export function reconcileDirect(owner:string,id:string):Promise<{state:string;amountReturned?:string}>
