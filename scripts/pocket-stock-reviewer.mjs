import {reviewerAddress} from '../contracts/stock-lab/managed-reviewer.mjs'
const mode=process.argv[2]
if(!['--check','--provision'].includes(mode)||process.argv.length!==3){
 console.error('Choose --check or --provision')
 process.exitCode=1
}else{
 try{console.log('Reviewer public address',await reviewerAddress(mode==='--provision'))}
 catch{console.error('Reviewer unavailable. Check Pocket CDP configuration and permissions.');process.exitCode=1}
}
