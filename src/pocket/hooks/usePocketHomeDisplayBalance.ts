type Values={total:number|null;cash:number|null}
type Snapshot=Values&{identities:Record<string,string>;at:number}
const memory=new Map<string,Snapshot>(),prefix='pocket:home-display:v1:'
const number=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=0
export default function usePocketHomeDisplayBalance(owner:string,identities:Record<string,string|null|undefined>,values:Values):Values{
 if(!owner)return {total:null,cash:null}
 const key=prefix+encodeURIComponent(owner.trim().toLowerCase())
 let saved=memory.get(key)
 if(!saved)try{const x=JSON.parse(localStorage.getItem(key)||'null');if(x&&Number.isFinite(x.at)&&x.at<=Date.now()+5000&&(x.total===null||number(x.total))&&(x.cash===null||number(x.cash))&&x.identities&&Object.values(x.identities).every(v=>typeof v==='string'))saved=x}catch{/* Invalid storage never supplies a display amount. */}
 const known=Object.fromEntries(Object.entries(identities).filter(([,v])=>typeof v==='string'&&v.length>0)) as Record<string,string>
 if(saved&&Object.entries(known).some(([network,id])=>saved!.identities[network]!==id)){
  saved=undefined;memory.delete(key);try{localStorage.removeItem(key)}catch{}
 }
 const next:Snapshot={total:number(values.total)?values.total:saved?.total??null,cash:number(values.cash)?values.cash:saved?.cash??null,identities:{...saved?.identities,...known},at:saved?.at||Date.now()}
 if(number(values.total)||number(values.cash)){
  if(!saved||saved.total!==next.total||saved.cash!==next.cash||JSON.stringify(saved.identities)!==JSON.stringify(next.identities)){
   next.at=Date.now();try{localStorage.setItem(key,JSON.stringify(next))}catch{/* Keep memory fallback. */}
  }
 }
 memory.set(key,next);if(memory.size>8)memory.delete(memory.keys().next().value!)
 return {total:next.total,cash:next.cash}
}
