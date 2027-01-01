import {pocketBridgeReceived,pocketBridgeOperationAssets} from './pocketBridgeOperation'
type FundingEvidence={
 quote:{rail?:string;source?:string;destination?:string;selectionKey?:string;id?:string;destinationAddress?:string;asset?:string;destinationAsset?:string}
 amountOut?:string;destinationTxHash?:string;deliveryConfirmed?:boolean;stockDeliveryProof?:string;stockFunding?:boolean;txHash?:string
}
// A quote or an observed destination transaction alone cannot establish a credit.
export function stockFundingStatus(p:FundingEvidence,state:string){
 const q=p.quote
 if(q.rail!=='cross'||q.destination!=='xlayer'||q.destinationAsset!=='USDC'||!q.source||q.source==='xlayer'||!q.asset||
    q.selectionKey!==[q.source,q.asset,'xlayer','USDC'].join(':'))return 'processing'
 try{pocketBridgeOperationAssets(q)}catch{return 'processing'}
 if(['failed','refunded','not_submitted','cancelled'].includes(state))return state
 const matched=p.stockFunding===true&&!!p.stockDeliveryProof&&p.stockDeliveryProof===stockDeliveryKey(p)
 const confirmed=state==='completed'||(state==='processing'&&(p.deliveryConfirmed===true||matched))
 const amount=pocketBridgeReceived(p,'completed')
 if(confirmed&&amount&&/^\d+(?:\.\d{1,6})?$/.test(amount)&&/^0x[0-9a-f]{64}$/i.test(p.destinationTxHash||''))return 'completed'
 return state==='completed'?'processing':state
}

export function stockDeliveryKey(p:FundingEvidence){
 const q=p.quote
 if(!p.stockFunding||!q.id||!p.txHash||!/^0x[0-9a-f]{40}$/i.test(q.destinationAddress||'')||!/^0x[0-9a-f]{64}$/i.test(p.destinationTxHash||'')||!p.amountOut)return ''
 return [q.id,q.selectionKey,p.txHash,p.destinationTxHash,q.destinationAddress,p.amountOut].join('|')
}
