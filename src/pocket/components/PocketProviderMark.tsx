import {useState} from 'react'
import {Landmark} from './PocketIcons'

export default function PocketProviderMark({src,size='inline',brand,waitForLogo=false}:{waitForLogo?:boolean;src?:string;size?:'inline'|'selector'|'list';brand?:string}){
 const [failed,setFailed]=useState(''),[loaded,setLoaded]=useState('')
 const mobile=brand?.toLowerCase()
 const colours=mobile==='mtn'?'bg-[#ffcc00]':mobile==='airtel'||mobile==='glo'||mobile==='etisalat'||mobile==='9mobile'?'bg-white':''
 return <span data-pocket-provider-mark className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${colours} ${size==='inline'?'h-[1em] w-[1em]':size==='selector'?'h-7 w-7':'h-9 w-9'}`}>
  <Landmark aria-hidden="true" style={{visibility:(waitForLogo?src && failed!==src:loaded===src)?'hidden':'visible'}} className="absolute inset-0 h-full w-full text-gray-500"/>{src&&failed!==src?<img src={src} alt="" onLoad={()=>setLoaded(src)} style={{opacity:loaded===src?1:0}} className={`relative h-full w-full rounded-full object-contain ${mobile?'p-[12%]':''}`} onError={()=>setFailed(src)}/>:null}
 </span>
}
