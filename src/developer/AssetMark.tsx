import {useRef,useEffect,useState,type ReactNode} from 'react'
import {Check,ChevronDown} from 'lucide-react'

const networks:Record<string,string>={base:'base-round.png',arc:'arc-logo.jpeg',arbitrum:'arbitrum-logo.jpeg',solana:'solana-logo.jpeg',ethereum:'ethereum-logo.png',polygon:'polygon-logo.png',celo:'celo-logo.svg',xlayer:'xlayer-logo.svg',bsc:'bnb.svg'}
const tokens:Record<string,string>={usdc:'usdc-circle-logo.png',usdt:'usdt.svg'}
export function AssetMark({name,chain=false,fallback=null,label=''}:{name:string;chain?:boolean;fallback?:ReactNode;label?:string}){
 const [failed,setFailed]=useState('')
 const icons=chain?networks:tokens,key=name.toLowerCase()
 const file=Object.hasOwn(icons,key)?icons[key]:''
 return file&&failed!==file?<img alt={label} data-network={chain?key:undefined} width={20} height={20} className="h-5 w-5 shrink-0 rounded-full object-contain" src={'/brand/'+file} onError={()=>setFailed(file)}/>:<>{fallback}</>
}

export const networkNames:Record<string,string>={base:'Base',arc:'Arc',solana:'Solana',arbitrum:'Arbitrum',ethereum:'Ethereum',polygon:'Polygon',celo:'Celo',bsc:'BNB Smart Chain',xlayer:'X Layer'}
export function HistoryFilter({title,options,value,change,kind}:{title:string;options:Record<string,string>;value:string;change:(value:string)=>void;kind?:'asset'|'network'}){
 const [open,setOpen]=useState(false)
 const root=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null)
 useEffect(()=>{
  if(!open)return
  const outside=(event:PointerEvent)=>{if(!root.current?.contains(event.target as Node))setOpen(false)}
  document.addEventListener('pointerdown',outside)
  return ()=>document.removeEventListener('pointerdown',outside)
 },[open])
 const icon=(key:string)=>kind&&key?<AssetMark chain={kind==='network'} name={key}/>:null
 return <div className="history-filter" ref={root} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false)}} onKeyDown={e=>{if(e.key==='Escape'&&open){e.preventDefault();setOpen(false);trigger.current?.focus()}}}>
  <button type="button" ref={trigger} aria-expanded={open} onClick={()=>setOpen(!open)}>
   {value?icon(value):kind&&<span className="icon-stack">{Object.keys(options).slice(0,2).map(key=><span key={key}>{icon(key)}</span>)}</span>}
   {options[value]||title}<ChevronDown size={14}/>
  </button>
  {open&&<div className="filter-choices" role="group" aria-label={title}>
   {Object.entries({'':title,...options}).map(([key,label])=><button type="button" key={key} aria-pressed={value===key} onClick={()=>{change(key);setOpen(false);trigger.current?.focus()}}>{icon(key)}{label}{value===key&&<Check size={15}/>}</button>)}
  </div>}
 </div>
}
