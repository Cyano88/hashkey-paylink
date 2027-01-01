// Polygon PoS RPC rejects "safe". Require a finalized milestone there.
export function marketBlockTag(chainId:number){
 if(chainId===8453)return 'safe' as const
 if(chainId===137)return 'finalized' as const
 throw Error('Unexpected market network')
}
