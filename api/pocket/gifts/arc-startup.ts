import {createPublicClient,http,getAddress,type Address} from 'viem'
import {queryDurablePostgres} from '../../render-durable-store.js'
import {readCircleUserWallet} from '../../circle-solana-email.js'
import {localCurrencyProfileRepository} from '../../local-currency-profile.js'
import {readCircleLink} from '../../privy-circle-link.js'
import {multiJournal} from '../gateway-multi-journal.mjs'
import {unifiedAccount} from '../gateway-unified.js'
import {consumePocketPaymentApproval} from '../payment-security.js'
import {arcStore,initializeArcStore} from './arc-store.js'
import {registerArcGiftRoutes} from './index.js'
import {GiftError} from './types.js'
import type {ArcManifest} from './arc-authority.js'

export async function startArcGifts(){
 const raw=process.env.POCKET_ARC_GIFT_MANIFEST
 if(!raw)return false
 const pinned:ArcManifest=JSON.parse(raw)
 if(getAddress(pinned.authority)!=='0x9491517BBBB60aDbbE45a1c518350fF7B708B11B'||
    getAddress(pinned.treasury)!=='0xcE5dF9e1115F81a2Fc2F65941B20B820d508e753')throw Error('Unexpected Arc roles')
 const client=createPublicClient({transport:http(process.env.PRIVATE_RPC_URL_ARC_MAINNET||'https://rpc.mainnet.arc.io',{retryCount:0,timeout:6000})})
 const db={query:queryDurablePostgres}
 const journal=multiJournal(queryDurablePostgres)
 await initializeArcStore(db)
 await registerArcGiftRoutes(pinned,{
  store:arcStore(db),now:()=>Math.floor(Date.now()/1000),
  directory:{profile:async id=>(await localCurrencyProfileRepository.getByPocketId(id))??undefined,wallet:readCircleLink},
  rail:{client,consume:consumePocketPaymentApproval,
   async readWallet(token,chain,id){
    const w=await readCircleUserWallet(token,chain,id)
    return w?.custodyType==='ENDUSER'?w:null
   },
   async available(address){
    const a=await unifiedAccount([{domain:26,depositor:address.toLowerCase()}])
    if(a.state!=='ready'||!a.units)throw new GiftError(409,'Your cash balance is updating.')
    return BigInt(a.units)
   },
   async withSource<T>(address:Address,run:()=>Promise<T>,owner:string):Promise<T>{
    try{return await journal.withArcGiftSource(owner,address.toLowerCase(),run)}
    catch(error){
     if(error instanceof Error&&error.message==='Cash source busy')throw new GiftError(409,'Another payment is in progress.')
     throw error
    }
   }
  }
 })
 return true
}
