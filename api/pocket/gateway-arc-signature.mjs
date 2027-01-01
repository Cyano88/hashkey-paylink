import {isAddress,parseAbi,zeroAddress} from 'viem'
const abi=parseAbi(['function isValidSignature(bytes32 hash,bytes signature) view returns (bytes4)'])
// Read-only. Digest must be recomputed by the server from the same reviewed intent.
// No fallback to EOA or alternate wallet. Circle acceptance remains a separate step.
export const checkArcSignature=(input,client)=>checkGatewaySignature(input,client,'arc')
export async function checkGatewaySignature({owner,link,wallet,digest,signature},client,chain,parallelBankReads=false){
  if(chain!=='arc'&&chain!=='base')return false
  const address=wallet?.address
  if(!owner||!link?.circleWalletId||link.privyUserId!==owner||link.chain!==chain||
    link.purpose!=='payment'||link.circleBlockchain!==chain.toUpperCase()||wallet?.id!==link.circleWalletId||
    wallet.blockchain!==chain.toUpperCase()||wallet.accountType!=='SCA'||wallet.custodyType!=='ENDUSER'||
    wallet.state!=='LIVE'||!isAddress(address)||address===zeroAddress||
    !isAddress(link.circleWalletAddress)||address.toLowerCase()!==link.circleWalletAddress.toLowerCase()||
    typeof digest!=='string'||!/^0x[0-9a-f]{64}$/i.test(digest)||typeof signature!=='string'||
    !/^0x(?:[0-9a-f]{2}){1,8192}$/i.test(signature))return false
  if(await client.getChainId()!==(chain==='arc'?5042:8453))return false
  const blockNumber=await client.getBlockNumber({cacheTime:0})
  if(typeof blockNumber!=='bigint')return false
  if(parallelBankReads){
    // Both reads use the same verified source chain and pinned block.
    const [code,result]=await Promise.all([
      client.getCode({address,blockNumber}),
      client.readContract({address,abi,functionName:'isValidSignature',args:[digest,signature],blockNumber})
    ])
    return !!code&&code!=='0x'&&result==='0x1626ba7e'
  }
  const code=await client.getCode({address,blockNumber})
  if(!code||code==='0x')return false
  return await client.readContract({address,abi,functionName:'isValidSignature',args:[digest,signature],blockNumber})==='0x1626ba7e'
}
