import type { ReactNode } from 'react'
import { nativeSignIn } from '../lib/authPlatform'
import type { SignInFlow } from '../lib/useSignInFlow'

type Props = {
  flow: SignInFlow
  idPrefix: string
  signedIn: boolean
  leading?: ReactNode
  trailing?: ReactNode
}

export function SignInMethods({ flow, idPrefix, signedIn, leading, trailing }: Props) {
  const {
    ready,
    step,
    setStep,
    email,
    setEmail,
    phone,
    setPhone,
    code,
    setCode,
    error,
    busy,
    googleButtonRef,
    google,
    apple,
    emailOn,
    phoneOn,
    anyMethod,
    googleOnWeb,
    providers,
    linking,
    signInWithGoogle,
    signInWithApple,
    sendEmail,
    sendPhone,
    submitCode,
  } = flow

  return (
    <>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}

      {step === 'methods' ? (
        <div className="signin-methods">
          {ready ? leading : null}
          {!ready ? <p className="signin-lead">Loading sign-in…</p> : null}
          {ready && google && nativeSignIn() ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void signInWithGoogle()}>
              {linking ? 'Add Google' : 'Continue with Google'}
            </button>
          ) : null}
          {ready && googleOnWeb ? <div ref={googleButtonRef} className="signin-google" /> : null}
          {ready && apple ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void signInWithApple()}>
              {linking ? 'Add Apple' : 'Continue with Apple'}
            </button>
          ) : null}
          {ready && emailOn ? (
            <button type="button" className="signin-provider" disabled={busy} onClick={() => setStep('email')}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4-8 5L4 8V6l8 5 8-5v2z"
                />
              </svg>
              <span>{linking ? 'Add email' : 'Continue with email'}</span>
            </button>
          ) : null}
          {ready && phoneOn ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setStep('phone')}>
              {linking ? 'Add phone' : 'Continue with phone'}
            </button>
          ) : null}
          {ready && providers && !anyMethod && !signedIn ? (
            <p className="signin-lead">Sign-in isn&apos;t set up on this server yet.</p>
          ) : null}
          {ready ? trailing : null}
        </div>
      ) : null}

      {step === 'email' ? (
        <form className="signin-form" onSubmit={sendEmail}>
          <label htmlFor={`${idPrefix}-email`}>Email</label>
          <input
            id={`${idPrefix}-email`}
            className="input"
            type="email"
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <div className="settings-reset-dialog-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setStep('methods')}>
              Back
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Sending…' : 'Send code'}
            </button>
          </div>
        </form>
      ) : null}

      {step === 'phone' ? (
        <form className="signin-form" onSubmit={sendPhone}>
          <label htmlFor={`${idPrefix}-phone`}>Phone number</label>
          <input
            id={`${idPrefix}-phone`}
            className="input"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            placeholder="555 123 4567"
            required
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
          <div className="settings-reset-dialog-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setStep('methods')}>
              Back
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Sending…' : 'Text code'}
            </button>
          </div>
        </form>
      ) : null}

      {step === 'email-code' || step === 'phone-code' ? (
        <form className="signin-form" onSubmit={submitCode}>
          <label htmlFor={`${idPrefix}-code`}>
            {step === 'email-code' ? `Code sent to ${email}` : `Code sent to ${phone}`}
          </label>
          <input
            id={`${idPrefix}-code`}
            className="input"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
          />
          <p className="signin-lead">
            {step === 'email-code'
              ? 'The email also has a link you can open on this website.'
              : 'Enter the 6-digit code from the text message.'}
          </p>
          <div className="settings-reset-dialog-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy}
              onClick={() => setStep(step === 'email-code' ? 'email' : 'phone')}
            >
              Back
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : linking ? 'Add' : 'Sign in'}
            </button>
          </div>
        </form>
      ) : null}
    </>
  )
}
