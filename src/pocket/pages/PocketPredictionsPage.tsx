import {useCallback,useState} from 'react'
import {useNavigate} from 'react-router-dom'
import PocketRouteShell from '../components/PocketRouteShell'
import PocketFlowHeader from '../components/PocketFlowHeader'
import PocketBitcoinPrediction from '../components/PocketBitcoinPrediction'
import usePocketIdentity from '../hooks/usePocketIdentity'
import {POCKET_BASE_PATH, POCKET_ROUTES, pocketApiUrl} from '../lib/pocketRoutes'

import usePocketPredictionValue from '../hooks/usePocketPredictionValue'
import {UserRound} from '../components/PocketIcons'
import PocketSelect from '../components/PocketSelect'
import PocketPredictionFunds from '../components/PocketPredictionFunds'
const predictionAssets=[{value:'BTC',label:'Bitcoin'},{value:'ETH',label:'Ethereum'},{value:'SOL',label:'Solana'}]
export default function PocketPredictionsPage({funds=false}:{funds?:boolean}){
  const [asset,setAsset]=useState('BTC')
  const [minutes,setMinutes]=useState(5)
  const series='WX'+asset+minutes+'M'
  const name=predictionAssets.find(option=>option.value===asset)!.label
  const [visible,setVisible]=useState(()=>localStorage.getItem('pocket.balanceVisible')!=='false')
  function toggle(){localStorage.setItem('pocket.balanceVisible',String(!visible));setVisible(!visible)}
  const value=usePocketPredictionValue()
  const amount=!visible?String.fromCharCode(0x2022).repeat(4):value.total===null?'':value.total.toLocaleString('en-US',{style:'currency',currency:'USD',notation:value.total>=100000?'compact':'standard'})
  const navigate=useNavigate(), {getAccessToken}=usePocketIdentity()
  const read=useCallback(async(query:{ticker:string;side:'up'|'down';units:string}|null,signal:AbortSignal)=>{
    const token=await getAccessToken()
    if(!token)throw Error('Sign in to Pocket.')
    const search='?'+new URLSearchParams({series,...(query??{})})
    const result=await fetch(pocketApiUrl('/api/pocket/world/preview'+search),{
      signal,cache:'no-store',headers:{authorization:'Bearer '+token},
    })
    if(!result.ok)throw Error('Market preview unavailable.')
    const data=await result.json()
    if(typeof data.ticker!=='string'||!data.ticker.startsWith(series+'-'))throw Error('Market changed.')
    return data
  },[getAccessToken,series])
  const open=(path:string)=>navigate(POCKET_BASE_PATH+path)
  return <PocketRouteShell active="services" refreshEnabled={false} onSelect={tab=>open(tab==='profile'?POCKET_ROUTES.profile:tab==='services'?POCKET_ROUTES.services:POCKET_ROUTES.home)}>
    <PocketFlowHeader title={funds?'Prediction funds':'Predictions'} centered wideActions rightAction={!funds&&<button aria-label={amount?'Prediction funds, '+amount:'Prediction funds'} className="ml-auto flex min-h-11 min-w-11 items-center justify-end gap-1.5 text-sm font-semibold tabular-nums" onClick={()=>open(POCKET_ROUTES.predictionFunds)}>{amount&&<span>{amount}</span>}<UserRound className="h-5 w-5 shrink-0"/></button>} onBack={()=>funds?navigate(-1):open(POCKET_ROUTES.services)}/>
    {funds?<PocketPredictionFunds onPredict={()=>navigate(-1)} visible={visible} toggle={toggle} value={value}/>:<>
      <div className="flex items-center gap-2"><button aria-pressed="true" className="min-h-10 rounded-full bg-gray-950 px-4 text-sm font-semibold text-white dark:bg-white dark:text-gray-950">Crypto</button><button disabled className="min-h-10 rounded-full bg-gray-100 px-3 text-sm text-gray-500 dark:bg-neutral-900 dark:text-gray-400">Sports <span className="ml-1 text-xs">Coming soon</span></button></div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PocketSelect ariaLabel="Prediction asset" value={asset} options={predictionAssets} onChange={setAsset} buttonClassName="flex min-h-11 items-center gap-2 text-sm font-semibold"/>
        <div className="flex gap-1" aria-label="Market duration">{[5,15,60].map(n=><button key={n} onClick={()=>setMinutes(n)} aria-pressed={minutes===n} className={'min-h-11 rounded-full px-3 text-sm font-semibold '+(minutes===n?'bg-gray-100 dark:bg-neutral-800':'text-gray-500 dark:text-gray-400')}>{n===60?'1 hr':n+' min'}</button>)}</div>
      </div>
      <PocketBitcoinPrediction key={series} read={read} asset={asset} name={name} available={visible?value.usdc:undefined}/>
    </>}
  </PocketRouteShell>
}
