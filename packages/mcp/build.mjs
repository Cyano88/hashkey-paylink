import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
// Only package the simulation logic. Replace the database adapter at build time.
const result=await build({
 stdin:{contents:"export {createDeveloperSandboxHandler} from './api/developer-sandbox.ts';export {SANDBOX_ASSETS,SANDBOX_ENDPOINT} from './src/lib/developerSandbox.ts'",resolveDir:fileURLToPath(new URL('../../',import.meta.url))},
 nodePaths:[fileURLToPath(new URL('./node_modules',import.meta.url))],minifyWhitespace:true,bundle:true,platform:'node',format:'esm',target:'node20',outfile:'dist/simulation.mjs',metafile:true,
 plugins:[{name:'isolated-storage',setup(b){
  b.onResolve({filter:/render-durable-store\.js$/},()=>({path:'memory',namespace:'fixture'}))
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export function readDurableJson(){throw Error('No database access')} export const mutateDurableJson=readDurableJson"}))
 }}]
})
if(Object.keys(result.metafile.inputs).some(p=>/render-durable-store|privy-circle-link|developer-projects\.ts/.test(p)))throw Error('Unexpected production dependency')
