import {usePrivy} from '@privy-io/react-auth'
import PocketKycPanel from '../pocket/components/PocketKycPanel'

export default function PersonalVerificationPanel(){
 const {getAccessToken,user}=usePrivy()
 const params = new URLSearchParams(window.location.search)
 const level = params.get('level') === 'advanced' ? 'advanced' : 'basic'
 return <div className="max-w-2xl">
  <h1 className="text-2xl font-semibold">Personal verification</h1>
  <p className="mt-3 text-sm leading-6 text-gray-500 dark:text-gray-400">
   {params.get('continueOnPhone') === '1'
     ? 'Use the same account you opened on your computer.'
     : 'We will check for an existing verification first. If needed, you can verify here with Smile ID.'}
  </p>
  <PocketKycPanel key={user?.id} getAccessToken={getAccessToken} email={user?.email?.address??''} surface="developer" initialLevel={level}/>
 </div>
}
