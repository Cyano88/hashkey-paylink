import {Capacitor,registerPlugin} from '@capacitor/core'
import {Haptics} from '@capacitor/haptics'

const PocketHaptics=registerPlugin<{keyTap():Promise<void>}>('PocketHaptics')

export function pocketKeypadHaptic(){
 if(Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('PocketHaptics'))void PocketHaptics.keyTap().catch(()=>{})
 else if(Capacitor.isNativePlatform()&&Capacitor.getPlatform()!=='android')void Haptics.selectionChanged().catch(()=>{})
}
