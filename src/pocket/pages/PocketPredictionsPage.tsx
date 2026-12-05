import {useCallback,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBitcoinPrediction from '../components/PocketBitcoinPrediction'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {POCKET_BASE_PATH, POCKET_ROUTES, pocketApiUrl} from '../lib/pocketRoutes'

import usePocketPredictionValue from '../hooks/usePocketPredictionValue'
import {UserRound} from '../components/PocketIcons'
import PocketPredictionFunds from '../components/PocketPredictionFunds'
export default function PocketPredictionsPage({funds=false}:{funds?:boolean}){
  const [visible,setVisible]=useState(()=>localStorage.getItem('pocket.balanceVisible')!=='false')
  function toggle(){localStorage.setItem('pocket.balanceVisible',String(!visible));setVisible(!visible)}
  const value=usePocketPredictionValue()
  const amount=!visible?String.fromCharCode(0x2022).repeat(4):value.total===null?'':value.total.toLocaleString('en-US',{style:'currency',currency:'USD',notation:value.total>=100000?'compact':'standard'})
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
    <PocketFlowHeader title={funds?'Prediction funds':'Predictions'} centered wideActions rightAction={!funds&&<button aria-label={amount?'Prediction funds, '+amount:'Prediction funds'} className="ml-auto flex min-h-11 min-w-11 items-center justify-end gap-1.5 text-sm font-semibold tabular-nums" onClick={()=>open(POCKET_ROUTES.predictionFunds)}>{amount&&<span>{amount}</span>}<UserRound className="h-5 w-5 shrink-0"/></button>} onBack={()=>funds?navigate(-1):open(POCKET_ROUTES.services)}/>
    {funds?<PocketPredictionFunds onPredict={()=>navigate(-1)} visible={visible} toggle={toggle} value={value} onSend={()=>open(POCKET_ROUTES.send+'?mode=address&network=solana&asset=USDC')}/>:<PocketBitcoinPrediction read={read} available={visible?value.usdc:undefined}/>}
  </PocketRouteShell>
}
