import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {mutateDurableJson,readDurableJson} from './render-durable-store.js'

const {PNG}=createRequire(import.meta.url)('pngjs') as {PNG:{sync:{write:(data:{width:number;height:number;data:Buffer})=>Buffer}}}
type Index=Record<string,string>
const indexKey=(owner:string)=>'business-logos:v1:'+owner
const imageKey=(id:string)=>'business-logo-png:v1:'+id
export function logoPixels(value:unknown,cover=false){
 const [width,height]=cover?[360,120]:[192,192]
 // Only fixed-size RGBA from the canvas. Never parse arbitrary image files here.
 if(typeof value!=='string'||value.length!==width*height*4/3*4||/[^a-zA-Z0-9+/]/.test(value))throw Object.assign(Error('Choose a valid logo.'),{status:400})
 return PNG.sync.write({width,height,data:Buffer.from(value,'base64')}).toString('base64')
}
export const businessLogos={
 async list(owner:string):Promise<Index>{return await readDurableJson<Index>(indexKey(owner))??{}},
 async image(id:string){return readDurableJson<string>(imageKey(id))},
 async change(owner:string,scope:string,expected:string,png:string|null){
  const next=png?randomUUID():''
  await mutateDurableJson<Index>(indexKey(owner),current=>{
   const index={...current}
   if((index[scope]||'')!==expected)throw Object.assign(Error('Logo changed. Refresh and try again.'),{status:409})
   if(next)index[scope]=next
   else delete index[scope]
   return index
  },async(client,previous)=>{
   if(next)await client.query('insert into render_durable_kv (store_key,value,updated_at) values ($1,$2::jsonb,now())',[imageKey(next),JSON.stringify(png)])
   const old=previous?.[scope]
   if(old)await client.query('delete from render_durable_kv where store_key=$1',[imageKey(old)])
  })
  return next
 }
}
