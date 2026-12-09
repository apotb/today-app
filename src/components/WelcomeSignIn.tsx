import logo from '../assets/logo.png'
import { useSignInFlow } from '../lib/useSignInFlow'
import { SignInMethods } from './SignInMethods'

export function WelcomeSignIn({ onSkip }: { onSkip: () => void }) {
  const flow = useSignInFlow({ active: true, user: null, accountReady: true })

  return (
    <div className="welcome-signin">
      <div className="welcome-signin-logo">
        <img src={logo} alt="Today" />
      </div>
      <div className="welcome-signin-actions">
        <SignInMethods flow={flow} idPrefix="welcome" signedIn={false} />
        {flow.step === 'methods' ? (
          <button type="button" className="btn btn-ghost" disabled={flow.busy} onClick={onSkip}>
            Skip
          </button>
        ) : null}
      </div>
    </div>
  )
}
