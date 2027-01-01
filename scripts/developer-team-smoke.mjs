import assert from 'node:assert/strict'
import { changeTeam, teamIndex, teamRole } from '../api/developer-team.ts'
import { createDeveloperProjectsHandler } from '../api/developer-projects.ts'

const owner = {userId:'owner', email:'owner@example.org'}
const member = {userId:'member', email:'invited@example.org'}
const other = {userId:'other', email:'other@example.org'}
const project = {id:'dev_teamtest1',ownerId:owner.userId,ownerEmail:owner.email,name:'One'}
let store = {projects:{[project.id]:project,dev_teamtest2:{...project,id:'dev_teamtest2'}}}
const invite = {action:'team-invite',projectId:project.id,email:member.email,role:'viewer'}
const handler = createDeveloperProjectsHandler({
  hasStore:()=>true,portalSecret:()=> 'A'.repeat(40),verify:async req=>req.identity,
  read:async()=>store,mutate:async (_,update)=>store=update(store),
})
async function call(identity, body, query={}) {
  const res={setHeader(){},statusCode:200,status(code){this.statusCode=code;return this},json(data){this.body=data}}
  await handler({identity,method:body?'POST':'GET',headers:{},query,body},res)
  return res
}
assert.equal((await call(other,invite)).statusCode,403)
assert.equal((await call(owner,{...invite,role:'owner'})).statusCode,400)
for(const role of ['viewer','developer','finance']){
  assert.equal((await call(owner,{...invite,role})).statusCode,200)
  assert.equal((await call(owner,invite)).statusCode,409)
  const listing=(await call(member,null,{resource:'team'})).body.projects
  assert.equal(listing.length,1)
  assert.equal(listing[0].members[0].state,'Invited')
  const memberId=listing[0].members[0].id
  const accept={action:'team-accept',projectId:project.id,memberId}
  assert.equal((await call(other,accept)).statusCode,403)
  assert.throws(()=>teamRole(store,project.id,member.userId))
  const stale=structuredClone(store)
  stale.projects[project.id].team[0].invitedAt=0
  assert.throws(()=>changeTeam(stale,member,accept))
  assert.equal((await call(member,accept)).statusCode,200)
  assert.equal(teamRole(store,project.id,member.userId),role)
  assert.throws(()=>teamRole(store,'dev_teamtest2',member.userId))
  assert.equal((await call(member,null,{resource:'payments',projectId:project.id})).statusCode,404)
  assert.equal((await call(member,null,{resource:'payment-totals',projectId:project.id})).statusCode,404)
  assert.deepEqual(teamIndex(store,other),[])
  const remove={...accept,action:'team-remove'}
  assert.equal((await call(member,remove)).statusCode,403)
  assert.equal((await call(owner,remove)).statusCode,200)
  assert.throws(()=>teamRole(store,project.id,member.userId))
  assert.equal((await call(member,accept)).statusCode,403)
}
console.log('PASS project invitations, duplicate and expired invites, identity, role isolation, owner-only management and revocation')
