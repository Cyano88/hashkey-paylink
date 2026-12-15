import {pickerAssetVisible} from './pocketPickerVisibility'
import {nativeSwapAssets,type NativeSwapNetwork} from './pocketNativeSwap'
import {POCKET_BSC} from './pocketBsc'
import {swapAssets} from './pocketXStocksSwap'

/** The network sheet previews the exact input used when that network is opened. */
export function pocketSwapNetworkInput(network:string,preferred:string|undefined,baseEurcEnabled=false):string{
 const assets=network==='arc'?[{symbol:'USDC'},{symbol:'EURC'}]
  :network==='xlayer'?swapAssets.filter(asset=>pickerAssetVisible(asset.symbol,network))
  :network==='bsc'?Object.values(POCKET_BSC.assets)
  :nativeSwapAssets(network as NativeSwapNetwork).filter(asset=>baseEurcEnabled||asset.symbol!=='EURC')
 return (assets.find(asset=>asset.symbol===preferred)||assets[0]).symbol
}
