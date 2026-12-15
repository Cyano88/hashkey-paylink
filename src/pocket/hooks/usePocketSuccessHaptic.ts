import {useEffect,useRef} from 'react'
import {pocketKeypadHaptic} from '../lib/pocketKeypadHaptic'

/** One gentle pulse for this success surface, including React effect replays. */
export default function usePocketSuccessHaptic(successful:boolean){
 const played=useRef(false)
 useEffect(()=>{
  if(!successful){played.current=false;return}
  if(played.current)return
  played.current=true
  pocketKeypadHaptic()
 },[successful])
}
