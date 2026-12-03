import {encodeFunctionData, erc20Abi, type Address} from 'viem'
import {readRecoveryEvmRpc, type ReadNetwork} from '../evm-read.js'

export async function readBridgeAssetBalance(network:ReadNetwork,token:{native?:boolean;address:string},owner:Address){
  const result=token.native
    ? await readRecoveryEvmRpc(network,'eth_getBalance',[owner,'latest'])
    : await readRecoveryEvmRpc(network,'eth_call',[{to:token.address,data:encodeFunctionData({abi:erc20Abi,functionName:'balanceOf',args:[owner]})},'latest'])
  if(typeof result!=='string'||!(token.native?/^0x[0-9a-f]+$/i:/^0x[0-9a-f]{64}$/i).test(result))throw Error('Unable to refresh the source balance.')
  return BigInt(result)
}
