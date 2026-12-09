import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { getAuthToken, setAuthToken } from '../lib/session'

/** Completes the link in a sign-in email. The iOS app uses the 6-digit code instead. */
export function EmailLinkPage() {
  const token = new URLSearchParams(window.location.search).get('token')
  const [message, setMessage] = useState(token ? 'Signing you in…' : 'This sign-in link is missing a token.')

  useEffect(() => {
    if (!token) return
    let cancelled = false
    const run = async () => {
      try {
        const result = await api.verifyEmail({ token }, Boolean(getAuthToken()))
        if (cancelled) return
        setAuthToken(result.token)
        window.location.assign('/')
      } catch (e) {
        if (!cancelled) setMessage(e instanceof Error ? e.message : 'Could not sign in.')
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [token])

  return (
    <div className="center-page">
      <p className="status" role="status">
        {message}
      </p>
    </div>
  )
}
