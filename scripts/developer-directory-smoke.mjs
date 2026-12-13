import assert from 'node:assert/strict'
import {createDeveloperProjectsHandler} from '../api/developer-projects.ts'
let store,identity={userId:'builder',email:'builder@example.test'}
const id='dev_directory12345678'
const handler=createDeveloperProjectsHandler({hasStore:()=>true,read:async()=>store,mutate:async(_k,fn)=>store=fn(store),verify:async()=>identity,requireVerification:()=>true,portalSecret:()=> 'directory-test-secret-more-than-32-characters',now:()=>new Date('2026-10-27T12:00:00Z'),createProjectId:()=>id})
async function call(method,body={},query={}){const res={statusCode:200,setHeader(){},status(v){this.statusCode=v;return this},json(v){this.body=v;return this}};await handler({method,body,query,headers:{}},res);return res}
assert.equal((await call('POST',{action:'create',name:'Example business',checkoutMode:'human',capabilities:['hosted_checkout']})).statusCode,201)
const profile={action:'directory-profile',projectId:id,enabled:true,introduction:'A software platform for independent sellers.'}
store.projects[id].directoryProfile={enabled:true,introduction:profile.introduction}
const before=structuredClone(store)
const result=await call('GET',{}, {resource:'businesses'})
assert.equal(result.statusCode,410)
assert.equal(result.body.businesses,undefined)
assert.equal((await call('POST',profile)).statusCode,410)
assert.deepEqual(store,before)
console.log('PASS retired business directory returns no listings and rejects edits without changing stored records.')
