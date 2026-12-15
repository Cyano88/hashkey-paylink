import {isPocketApprovalCancelled} from '../lib/pocketApprovalCancelled'
import {pocketPricingMessage} from '../lib/pocketPricingMessage'

/** Render once, next to the action on the currently active form or sheet. */
export default function PocketActionFeedback({message,status=false,expired=false,centered=false}:{message?:string;status?:boolean;expired?:boolean;centered?:boolean}){
 if(!message)return null
 const cancelled=isPocketApprovalCancelled(message||'')
 return <p role={status||cancelled||expired?'status':'alert'} className={'my-2 text-xs leading-5 text-gray-500 dark:text-gray-400'+(centered?' text-center':'')}>{message?(cancelled?'Approval cancelled.':pocketPricingMessage(message)):''}</p>
}
