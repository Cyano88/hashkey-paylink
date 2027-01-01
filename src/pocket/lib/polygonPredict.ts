import {encodeFunctionData,erc20Abi,getAddress,parseAbi,zeroAddress,type Address,type Hex} from 'viem'

// Polygon PoS only. Encode the calls locally, never sign provider-supplied calldata.
export const polygonPredict={
 usdc:'0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
 bridged:'0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174',
 cash:'0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB',
 on:'0x93070a847efEf7F70739046A929D47a521F5B8ee',
 off:'0x2957922Eb93258b93368531d39fAcCA3B4dC5854',
 router:'0xE592427A0AEce92De3Edee1F18E0157C05861564',
 quoter:'0x61fFE014bA17989E743c5F6cB21bF9697530B21e'
} as const
const p=polygonPredict
const abi=parseAbi([
 'function wrap(address,address,uint256)',
 'function unwrap(address,address,uint256)',
 'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)',
 'function exactOutputSingle((address,address,uint24,address,uint256,uint256,uint256,uint160)) payable returns (uint256)'
])
export type PolygonTerms={amount:string;minimumUnits:string;expires:number;wallet:Address;market:Address}
export function polygonCalls(fund:boolean,t:PolygonTerms){
 const market=getAddress(t.market),wallet=getAddress(t.wallet)
 if(market===wallet||[market,wallet].some(a=>a===zeroAddress||Object.values(p).some(x=>getAddress(x)===a)))throw Error('Check wallets')
 if(!Number.isSafeInteger(t.expires)||t.expires<=0||![t.amount,t.minimumUnits].every(x=>/^[1-9]\d{0,17}$/.test(x)))throw Error('Check amounts')
 const amount=BigInt(t.amount),min=BigInt(t.minimumUnits),deadline=BigInt(Math.floor(t.expires/1000))
 if(amount<1000000n||min*1000n<amount*995n||min*1000n>amount*1005n)throw Error('Price outside range')
 const call=(target:Address,data:Hex)=>({target,value:'0',data})
 const approve=(token:Address,spender:Address,n:bigint)=>call(token,encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[spender,n]}))
 // Exact output lets us wrap every USDC.e unit. Clear the unused USDC allowance in the same batch.
 return fund?[
  approve(p.usdc,p.router,amount),
  call(p.router,encodeFunctionData({abi,functionName:'exactOutputSingle',args:[[p.usdc,p.bridged,100,wallet,deadline,min,amount,0n]]})),
  approve(p.usdc,p.router,0n),
  approve(p.bridged,p.on,min),
  call(p.on,encodeFunctionData({abi,functionName:'wrap',args:[p.bridged,market,min]}))
 ]:[
  approve(p.cash,p.off,amount),
  call(p.off,encodeFunctionData({abi,functionName:'unwrap',args:[p.bridged,market,amount]})),
  approve(p.bridged,p.router,amount),
  call(p.router,encodeFunctionData({abi,functionName:'exactInputSingle',args:[[p.bridged,p.usdc,100,wallet,deadline,amount,min,0n]]}))
 ]
}
