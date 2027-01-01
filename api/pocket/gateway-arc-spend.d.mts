type Field={name:string;type:string}
export function gatewayTypedData<T>(message:T):{
 data:{domain:{name:'GatewayWallet';version:'1'};primaryType:'BurnIntent';message:T
 types:{EIP712Domain:Field[];BurnIntent:Field[];TransferSpec:Field[]}}
 digest:`0x${string}`
}
