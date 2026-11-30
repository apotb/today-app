import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { api, type AuthProviders, type AuthResult, type AuthUser } from '../api/client'
import { showAppleSignIn, showGoogleSignIn, nativeSignIn } from '../lib/authPlatform'
import { isSignInCanceled, nativeAppleSignIn, nativeGoogleIdToken } from '../lib/nativeAuth'
import { getAuthToken, setAuthToken, signOutLocal } from '../lib/session'

type Step = 'methods' | 'email' | 'email-code' | 'phone' | 'phone-code'

type GoogleAccounts = {
  id: {
    initialize: (config: {
      client_id: string
      callback: (response: { credential: string }) => void
    }) => void
    renderButton: (parent: HTMLElement, options: Record<string, string | number>) => void
  }
}

type AppleAuth = {
  init: (config: { clientId: string; scope: string; redirectURI: string; usePopup: boolean }) => void
  signIn: () => Promise<{
    authorization: { id_token: string }
    user?: { name?: { firstName?: string; lastName?: string } }
  }>
}

declare global {
  interface Window {
    google?: { accounts: GoogleAccounts }
    AppleID?: { auth: AppleAuth }
  }
}

const loadScript = (src: string) =>
  new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`)
    if (existing?.dataset.loaded === 'true') {
      resolve()
      return
    }
    const script = existing ?? document.createElement('script')
    script.addEventListener(
      'load',
      () => {
        script.dataset.loaded = 'true'
        resolve()
      },
      { once: true },
    )
    script.addEventListener('error', () => reject(new Error('Could not load sign-in.')), { once: true })
    if (!existing) {
      script.src = src
      script.async = true
      document.head.appendChild(script)
    }
  })

const providerLabel: Record<AuthUser['providers'][number], string> = {
  google: 'Google',
  apple: 'Apple',
  email: 'Email',
  phone: 'Phone',
}

const accountLabel = (user: AuthUser) => user.displayName || user.email || user.phone || 'your account'

export function SignInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const titleId = useId()
  const googleButtonRef = useRef<HTMLDivElement>(null)
  const googleHandler = useRef<(idToken: string) => void>(() => {})
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(false)
  const signedInRef = useRef(false)
  onCloseRef.current = onClose
  const [providers, setProviders] = useState<AuthProviders | null>(null)
  const [user, setUser] = useState<AuthUser | null>(null)
  const [ready, setReady] = useState(false)
  const [step, setStep] = useState<Step>('methods')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  busyRef.current = busy

  const linking = Boolean(user)

  const finish = (result: AuthResult) => {
    signedInRef.current = true
    setAuthToken(result.token)
    window.location.assign('/')
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      if (!signedInRef.current && !isSignInCanceled(e)) {
        setError(e instanceof Error ? e.message : 'Could not sign in.')
      }
    } finally {
      setBusy(false)
    }
  }

  googleHandler.current = (idToken: string) => {
    void run(async () => {
      finish(await api.signInGoogle(idToken, linking))
    })
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setStep('methods')
    setError('')
    setCode('')
    setReady(false)
    const load = async () => {
      try {
        const next = await api.authProviders()
        if (cancelled) return
        setProviders(next)
        if (!getAuthToken()) {
          setUser(null)
          return
        }
        try {
          const me = await api.authMe()
          if (!cancelled) setUser(me.user)
        } catch {
          if (!cancelled) setUser(null)
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load sign-in.')
      } finally {
        if (!cancelled) setReady(true)
      }
    }
    void load()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const googleOnWeb = Boolean(providers && showGoogleSignIn(providers.google) && !nativeSignIn())

  useEffect(() => {
    if (!open || !ready || step !== 'methods' || !googleOnWeb) return
    const parent = googleButtonRef.current
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID
    if (!parent || !clientId) return
    let cancelled = false
    const render = async () => {
      try {
        await loadScript('https://accounts.google.com/gsi/client')
        if (cancelled || !window.google) return
        parent.replaceChildren()
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => googleHandler.current(response.credential),
        })
        window.google.accounts.id.renderButton(parent, {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          text: 'continue_with',
          width: Math.min(320, parent.clientWidth || 320),
        })
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load Google sign-in.')
      }
    }
    void render()
    return () => {
      cancelled = true
    }
  }, [open, ready, step, googleOnWeb])

  if (!open) return null

  const connected = new Set(user?.providers ?? [])
  const google = Boolean(providers && showGoogleSignIn(providers.google) && !connected.has('google'))
  const apple = Boolean(providers && showAppleSignIn(providers.apple) && !connected.has('apple'))
  const emailOn = Boolean(providers?.email && !connected.has('email'))
  const phoneOn = Boolean(providers?.phone && !connected.has('phone'))
  const anyMethod = google || apple || emailOn || phoneOn

  const signInWithGoogle = () =>
    run(async () => {
      const idToken = await nativeGoogleIdToken()
      finish(await api.signInGoogle(idToken, linking))
    })

  const signInWithApple = () =>
    run(async () => {
      if (nativeSignIn()) {
        const result = await nativeAppleSignIn()
        finish(await api.signInApple(result.idToken, result.fullName, linking))
        return
      }
      const clientId = import.meta.env.VITE_APPLE_SERVICES_ID
      if (!clientId) throw new Error('Apple sign-in is not configured.')
      await loadScript('https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js')
      if (!window.AppleID) throw new Error('Could not load Apple sign-in.')
      window.AppleID.auth.init({
        clientId,
        scope: 'name email',
        redirectURI: `${window.location.origin}/auth/apple`,
        usePopup: true,
      })
      try {
        const result = await window.AppleID.auth.signIn()
        const name = [result.user?.name?.firstName, result.user?.name?.lastName].filter(Boolean).join(' ')
        finish(await api.signInApple(result.authorization.id_token, name || null, linking))
      } catch (e) {
        const code = typeof e === 'object' && e && 'error' in e ? String(e.error) : ''
        if (/cancel|popup_closed/i.test(code)) return
        throw e instanceof Error ? e : new Error('Apple sign-in failed.')
      }
    })

  const sendEmail = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await api.startEmail(email, linking)
      setStep('email-code')
      setCode('')
    })
  }

  const sendPhone = (event: FormEvent) => {
    event.preventDefault()
    void run(async () => {
      await api.startPhone(phone, linking)
      setStep('phone-code')
      setCode('')
    })
  }

  const submitCode = (event: FormEvent) => {
    event.preventDefault()
    if (busyRef.current) return
    busyRef.current = true
    void run(async () => {
      if (step === 'email-code') finish(await api.verifyEmail({ email, code }, linking))
      else finish(await api.verifyPhone(phone, code, linking))
    })
  }

  const signOut = () =>
    run(async () => {
      try {
        await api.logout()
      } catch {
        /* The token may already be gone. This device still signs out. */
      }
      signOutLocal()
      window.location.assign('/')
    })

  return createPortal(
    <div
      className="modal-backdrop settings-reset-backdrop"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div
        className="settings-reset-dialog signin-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id={titleId}>{user ? 'Account' : 'Sign in'}</h2>
        {user ? (
          <p className="signin-lead">
            Signed in as {accountLabel(user)}. Likes and saved events sync to your other devices.
          </p>
        ) : (
          <p className="signin-lead">
            Sign in to keep your likes and saved events when you switch devices. You can keep using Today on this
            device without an account.
          </p>
        )}
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}

        {step === 'methods' ? (
          <div className="signin-methods">
            {user && user.providers.length > 0 ? (
              <ul className="signin-connected">
                {user.providers.map((provider) => (
                  <li key={provider}>{providerLabel[provider]} connected</li>
                ))}
              </ul>
            ) : null}
            {!ready ? <p className="signin-lead">Loading sign-in…</p> : null}
            {ready && google && nativeSignIn() ? (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void signInWithGoogle()}>
                {linking ? 'Add Google' : 'Continue with Google'}
              </button>
            ) : null}
            {ready && googleOnWeb && !connected.has('google') ? (
              <div ref={googleButtonRef} className="signin-google" />
            ) : null}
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
            {ready && providers && !anyMethod && !user ? (
              <p className="signin-lead">Sign-in isn&apos;t set up on this server yet.</p>
            ) : null}
            {user ? (
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void signOut()}>
                {busy ? 'Signing out…' : 'Sign out'}
              </button>
            ) : null}
          </div>
        ) : null}

        {step === 'email' ? (
          <form className="signin-form" onSubmit={sendEmail}>
            <label htmlFor="signin-email">Email</label>
            <input
              id="signin-email"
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
            <label htmlFor="signin-phone">Phone number</label>
            <input
              id="signin-phone"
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
            <label htmlFor="signin-code">
              {step === 'email-code' ? `Code sent to ${email}` : `Code sent to ${phone}`}
            </label>
            <input
              id="signin-code"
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

        <div className="settings-reset-dialog-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
