import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { api, type AuthProviders, type AuthResult, type AuthUser } from '../api/client'
import { showAppleSignIn, showGoogleSignIn, nativeSignIn } from './authPlatform'
import { isSignInCanceled, nativeAppleSignIn, nativeGoogleIdToken } from './nativeAuth'
import { markWelcomeSignInSeen } from './onboardingStorage'
import { setAuthToken } from './session'

export type SignInStep = 'methods' | 'email' | 'email-code' | 'phone' | 'phone-code'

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

export type SignInFlow = {
  ready: boolean
  step: SignInStep
  email: string
  setEmail: (value: string) => void
  phone: string
  setPhone: (value: string) => void
  code: string
  setCode: (value: string) => void
  error: string
  busy: boolean
  googleButtonRef: RefObject<HTMLDivElement | null>
  google: boolean
  apple: boolean
  emailOn: boolean
  phoneOn: boolean
  anyMethod: boolean
  googleOnWeb: boolean
  providers: AuthProviders | null
  linking: boolean
  setStep: (step: SignInStep) => void
  signInWithGoogle: () => void
  signInWithApple: () => void
  sendEmail: (event: FormEvent) => void
  sendPhone: (event: FormEvent) => void
  submitCode: (event: FormEvent) => void
  run: (fn: () => Promise<void>) => void
}

export function useSignInFlow({
  active,
  user,
  accountReady,
  onEscape,
}: {
  active: boolean
  user: AuthUser | null
  accountReady: boolean
  onEscape?: () => void
}): SignInFlow {
  const googleButtonRef = useRef<HTMLDivElement>(null)
  const googleHandler = useRef<(idToken: string) => void>(() => {})
  const busyRef = useRef(false)
  const signedInRef = useRef(false)
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const [providers, setProviders] = useState<AuthProviders | null>(null)
  const [providersLoaded, setProvidersLoaded] = useState(false)
  const [step, setStep] = useState<SignInStep>('methods')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  busyRef.current = busy

  const linking = Boolean(user)
  const ready = providersLoaded && accountReady

  const finish = (result: AuthResult) => {
    signedInRef.current = true
    markWelcomeSignInSeen()
    setAuthToken(result.token)
    window.location.assign('/')
  }

  const run = (fn: () => Promise<void>) => {
    setBusy(true)
    setError('')
    void (async () => {
      try {
        await fn()
      } catch (e) {
        if (!signedInRef.current && !isSignInCanceled(e)) {
          setError(e instanceof Error ? e.message : 'Could not sign in.')
        }
      } finally {
        setBusy(false)
      }
    })()
  }

  googleHandler.current = (idToken: string) => {
    void run(async () => {
      finish(await api.signInGoogle(idToken, linking))
    })
  }

  useEffect(() => {
    if (!active) return
    let cancelled = false
    setStep('methods')
    setError('')
    setCode('')
    setProvidersLoaded(false)
    const load = async () => {
      try {
        const next = await api.authProviders()
        if (!cancelled) setProviders(next)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load sign-in.')
      } finally {
        if (!cancelled) setProvidersLoaded(true)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [active])

  const escapeEnabled = onEscape != null

  useEffect(() => {
    if (!active || !escapeEnabled) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onEscapeRef.current?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, escapeEnabled])

  const connected = new Set(user?.providers ?? [])
  const google = Boolean(providers && showGoogleSignIn(providers.google) && !connected.has('google'))
  const apple = Boolean(providers && showAppleSignIn(providers.apple) && !connected.has('apple'))
  const emailOn = Boolean(providers?.email && !connected.has('email'))
  const phoneOn = Boolean(providers?.phone && !connected.has('phone'))
  const anyMethod = google || apple || emailOn || phoneOn
  const googleOnWeb = Boolean(providers && showGoogleSignIn(providers.google) && !nativeSignIn() && !connected.has('google'))

  useEffect(() => {
    if (!active || !ready || step !== 'methods' || !googleOnWeb) return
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
  }, [active, ready, step, googleOnWeb])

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
        const codeName = typeof e === 'object' && e && 'error' in e ? String(e.error) : ''
        if (/cancel|popup_closed/i.test(codeName)) return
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

  return {
    ready,
    step,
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
    setStep,
    signInWithGoogle,
    signInWithApple,
    sendEmail,
    sendPhone,
    submitCode,
    run,
  }
}
