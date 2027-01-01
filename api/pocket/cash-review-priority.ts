import {networkEnabled} from '../../src/lib/networkAvailability.js'

// Optional historical scans only. Never delay recent transfers, settlement,
// notifications or an in-flight cursor commit. Bound deferral even under load.
export function cashReviewPriority(now=Date.now){
 let until=0,nextWindow=0
 return {
  begin(){
   const time=now()
   if(time<nextWindow)return
   until=time+20_000
   nextWindow=time+30_000
  },
  deferHistory(network:string){
   return now()<until&&!networkEnabled(network)
  }
 }
}
export const cashPriority=cashReviewPriority()
