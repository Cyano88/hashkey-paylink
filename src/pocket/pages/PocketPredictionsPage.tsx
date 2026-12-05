import {useCallback} from 'react'
import {useNavigate} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBitcoinPrediction from '../components/PocketBitcoinPrediction'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {POCKET_BASE_PATH, POCKET_ROUTES, pocketApiUrl} from '../lib/pocketRoutes'

export default function PocketPredictionsPage(){
  const navigate=useNavigate(), {getAccessToken}=usePocketIdentity()
  const read=useCallback(async(query:{ticker:string;side:'up'|'down';units:string}|null,signal:AbortSignal)=>{
    const token=await getAccessToken()
    if(!token)throw Error('Sign in to Pocket.')
    const search=query?'?'+new URLSearchParams(query):''
    const result=await fetch(pocketApiUrl('/api/pocket/world/preview'+search),{
      signal,cache:'no-store',headers:{authorization:'Bearer '+token},
    })
    if(!result.ok)throw Error('Market preview unavailable.')
    return result.json()
  },[getAccessToken])
  const open=(path:string)=>navigate(POCKET_BASE_PATH+path)
  return <PocketRouteShell active="services" refreshEnabled={false} onSelect={tab=>open(tab==='profile'?POCKET_ROUTES.profile:tab==='services'?POCKET_ROUTES.services:POCKET_ROUTES.home)}>
    <PocketFlowHeader title="Predictions" centered onBack={()=>open(POCKET_ROUTES.services)}/>
    <PocketBitcoinPrediction read={read}/>
  </PocketRouteShell>
}
