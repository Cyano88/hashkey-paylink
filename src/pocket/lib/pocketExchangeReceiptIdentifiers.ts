/** Show the provider reference only until an onchain transaction ID exists.
 * EVM hashes are case-insensitive; Solana signatures and references are not. */
export function pocketExchangeReceiptIdentifiers<T>(rows:Array<[string,T]>):Array<[string,T]>{
 const key=(value:T)=>{
  if(typeof value!=='string')return undefined
  const text=value.trim()
  return /^0x[\da-f]{64}$/i.test(text)?text.toLowerCase():text||undefined
 }
 const transaction=(label:string)=>/^(transaction|transaction id|txid)$/i.test(label.trim())
 const hashes=new Set(rows.filter(([label])=>transaction(label)).map(([,value])=>key(value)).filter(Boolean))
 const seen=new Set<string>()
 return rows.flatMap(([label,value]):Array<[string,T]>=>{
  const id=key(value)
  if(transaction(label)){
   if(!id||seen.has(id))return []
   seen.add(id)
   return [['Transaction ID',value]]
  }
  if(/^reference$/i.test(label.trim())&&hashes.size>0)return []
  return [[label,value]]
 })
}
