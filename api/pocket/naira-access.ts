import {createHash} from 'node:crypto'

// Only an authenticated, immutable owner can be selected. Missing, wildcard,
// malformed or multiple selectors never open access to other accounts.
export function nairaOwner(owner:string){
 const target=process.env.POCKET_NAIRA_OWNER_SHA256
 return !!owner&&!!target&&/^[a-f0-9]{64}$/.test(target)&&createHash('sha256').update(owner).digest('hex')===target
}
