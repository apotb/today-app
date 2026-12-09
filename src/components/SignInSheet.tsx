import { useEffect, useId, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, type AuthUser } from '../api/client'
import { SignInMethods } from './SignInMethods'
import { useSignInFlow } from '../lib/useSignInFlow'
import { getAuthToken, signOutLocal } from '../lib/session'

const providerLabel: Record<AuthUser['providers'][number], string> = {
  google: 'Google',
  apple: 'Apple',
  email: 'Email',
  phone: 'Phone',
}

const accountLabel = (user: AuthUser) => user.displayName || user.email || user.phone || 'your account'

export function SignInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const titleId = useId()
  const [user, setUser] = useState<AuthUser | null>(null)
  const [accountReady, setAccountReady] = useState(false)
  const flow = useSignInFlow({
    active: open,
    user,
    accountReady,
    onEscape: onClose,
  })

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setAccountReady(false)
    const load = async () => {
      if (!getAuthToken()) {
        if (cancelled) return
        setUser(null)
        setAccountReady(true)
        return
      }
      try {
        const me = await api.authMe()
        if (!cancelled) setUser(me.user)
      } catch {
        if (!cancelled) setUser(null)
      } finally {
        if (!cancelled) setAccountReady(true)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [open])

  const signOut = () =>
    flow.run(async () => {
      try {
        await api.logout()
      } catch {
        /* The token may already be gone. This device still signs out. */
      }
      signOutLocal()
      window.location.assign('/')
    })

  if (!open) return null

  return createPortal(
    <div
      className="modal-backdrop settings-reset-backdrop"
      onClick={() => {
        if (!flow.busy) onClose()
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
        <SignInMethods
          flow={flow}
          idPrefix="signin"
          signedIn={Boolean(user)}
          leading={
            user && user.providers.length > 0 ? (
              <ul className="signin-connected">
                {user.providers.map((provider) => (
                  <li key={provider}>{providerLabel[provider]} connected</li>
                ))}
              </ul>
            ) : null
          }
          trailing={
            user ? (
              <button type="button" className="btn btn-ghost" disabled={flow.busy} onClick={() => void signOut()}>
                {flow.busy ? 'Signing out…' : 'Sign out'}
              </button>
            ) : null
          }
        />
        <div className="settings-reset-dialog-actions">
          <button type="button" className="btn btn-ghost" disabled={flow.busy} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
