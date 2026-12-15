import type {BitcoinMarket} from './PocketBitcoinPrediction'
const percent=(n:number)=>(n*100).toFixed(1)+'%'
const time=(n:number)=>new Date(n*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
export default function PocketEquityOddsChart({market:m,name,longTerm=false}:{longTerm?:boolean;market:BitcoinMarket;name:string}){
 const points=(m.points||[]).filter(p=>p.ts>=m.opensAt&&p.ts<m.closesAt&&Number.isFinite(p.percentage)&&p.percentage>=0&&p.percentage<=1)
 const last=points.at(-1)
 const finish=longTerm?Math.min(m.closesAt,Math.floor(Date.now()/1000)):m.closesAt
 const begin=longTerm?Math.max(m.opensAt,finish-86400):m.opensAt
 const x=(ts:number)=>4+266*Math.max(0,Math.min(1,(ts-begin)/(finish-begin)))
 const y=(v:number)=>128-118*v
 const tone=last&&last.percentage<.5?'#ed5972':'#00a779'
 const path=points.map(p=>x(p.ts)+','+y(p.percentage)).join(' ')
 return <figure className="m-0 overflow-hidden rounded-3xl border border-gray-200 bg-gradient-to-br from-white via-emerald-50/30 to-rose-50/30 p-4 shadow-sm dark:border-neutral-800 dark:from-[#101415] dark:via-[#101a17] dark:to-[#1b1216] dark:shadow-none">
   <div className="grid grid-cols-2 gap-3">
    <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">{longTerm?'Odds history':'Price to beat'}</p><p className="mt-1 min-h-7 text-lg font-semibold tabular-nums">{longTerm?'24 hours':m.target.replace(/^Price to beat: /,'')}</p></div>
    <div className="min-w-0 rounded-2xl bg-gray-50/90 p-3 dark:bg-white/[0.035]"><p className="text-xs font-medium text-gray-600 dark:text-gray-400">{longTerm?'Chance of Yes':'Chance of Up'}</p><p className="mt-1 min-h-7 text-lg font-semibold tabular-nums">{last?percent(last.percentage):'Waiting'}</p></div>
   </div>
   {last?<svg className="my-2 block h-36 w-full" viewBox="0 0 320 138" role="img" aria-label={name+(longTerm?' chance of Yes over time':' chance of Up over time')}>
     {[1,.75,.5,.25,0].map(v=><g key={v}><line x1="4" x2="274" y1={y(v)} y2={y(v)} stroke="currentColor" opacity={v===.5?.27:.09} strokeDasharray={v===.5?'4 4':undefined}/><text x="316" textAnchor="end" y={y(v)+3} fontSize="10" fill="currentColor" opacity=".65">{v*100}%</text></g>)}
     <polyline fill="none" stroke={tone} strokeWidth="2.5" strokeLinejoin="round" points={path}/>
     <circle cx={x(last.ts)} cy={y(last.percentage)} r="4" fill={tone}/><circle cx={x(last.ts)} cy={y(last.percentage)} r="8" fill={tone} opacity=".18"/>
   </svg>:<p className="grid h-36 place-items-center text-sm text-gray-500" role="status">Waiting for the first odds update</p>}
   <div className="flex justify-between pr-10 text-xs font-medium text-gray-600 dark:text-gray-400"><span>{time(begin)}</span><span>{time(finish)}</span></div>
   <figcaption className="mt-3 flex justify-between text-xs font-medium text-gray-600 dark:text-gray-400"><span>{longTerm?'World odds · Hourly':'World odds'}</span>{last&&<span>As of {new Date(last.ts*1000).toLocaleTimeString()}</span>}</figcaption>
  </figure>
}
