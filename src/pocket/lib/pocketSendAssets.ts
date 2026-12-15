import {pocketWalletAssetOptions} from './pocketNativeAssets'
import {pocketBaseEurcEnabled} from './pocketEurcRelease'
export function pocketSendAssetOptions(usdt:boolean,native:boolean){
 return [...pocketWalletAssetOptions(usdt,native),{value:'USDe',label:'USDe'},{value:'USDG',label:'USDG'},...(pocketBaseEurcEnabled?[{value:'EURC',label:'EURC'}]:[])]
}
