import { randomUUID } from 'node:crypto'

export type Membership = {
  id: string
  email: string
  role: 'viewer' | 'finance' | 'developer'
  invitedAt: number
  userId?: string
}

type Identity = { userId: string; email: string }
type Project = {
  id: string
  name: string
  ownerId: string
  ownerEmail: string
  removal?: unknown
  businessPausedAt?:string
  team?: Membership[]
}
type Store = { projects: Record<string, Project> }
const lifetime = 7 * 86400000
function reject(message: string, status = 403): never {
  throw Object.assign(new Error(message), { status })
}
function invited(member: Membership, identity: Identity) {
  return !member.userId && identity.email && member.email === identity.email &&
    member.invitedAt + lifetime > Date.now()
}

export function teamIndex(store: Store | undefined, identity: Identity) {
  return Object.values(store?.projects ?? {}).flatMap(project => {
    if (project.removal || project.businessPausedAt) return []
    const owner = project.ownerId === identity.userId
    const members = (project.team ?? []).filter(member =>
      owner || member.userId === identity.userId || invited(member, identity))
    if (!owner && !members.length) return []
    return [{
      id: project.id, name: project.name, owner,
      members: members.map(member => ({
        id: member.id, role: member.role, email: member.email,
        state: member.userId ? 'Active' : member.invitedAt + lifetime > Date.now() ? 'Invited' : 'Expired'
      }))
    }]
  })
}

export function changeTeam<T extends Store>(store: T | undefined, identity: Identity, body: Record<string, unknown>): T {
  const id = body.projectId
  if (!store || typeof id !== 'string' || !Object.hasOwn(store.projects, id)) reject('App unavailable.', 404)
  const project = store.projects[id]
  if (project.removal) reject('App unavailable.', 404)
  const members = project.team ?? []
  const member = members.find(item => item.id === body.memberId)
  const owner = project.ownerId === identity.userId
  let team: Membership[]
  if (body.action === 'team-invite' && owner) {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const role = body.role
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) reject('Enter a valid email address.', 400)
    if (email === identity.email || email === project.ownerEmail?.toLowerCase()) reject('You already own this app.', 400)
    if (role !== 'viewer' && role !== 'finance' && role !== 'developer') reject('Choose a role.', 400)
    const current = members.filter(item => item.userId || item.invitedAt + lifetime > Date.now())
    if (current.some(item => item.email === email)) reject('This email already has access or a pending invitation.', 409)
    team = [...current, { id: randomUUID(), email, role, invitedAt: Date.now() }]
  } else if (body.action === 'team-remove' && owner && member) {
    team = members.filter(item => item.id !== member.id)
  } else if (body.action === 'team-accept' && member && invited(member, identity) && !owner) {
    if (members.some(item => item.userId === identity.userId)) reject('You already have access.', 409)
    team = members.map(item => item === member ? { ...item, userId: identity.userId } : item)
  } else {
    reject('This invitation or action is unavailable.')
  }
  return { ...store, projects: { ...store.projects, [id]: { ...project, team } } }
}

export function teamRole(store: Store | undefined, projectId: string, userId: string) {
  const project = store?.projects[projectId]
  if (!project || project.removal || !Object.hasOwn(store!.projects, projectId)) reject('App unavailable.', 404)
  const role = project.team?.find(item => item.userId === userId)?.role
  if (role !== 'viewer' && role !== 'finance' && role !== 'developer') reject('Access has been removed.')
  return role
}
