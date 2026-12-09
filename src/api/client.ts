import type { EventCategory, EventItem } from '../types/models'
import type { StoredLocation } from '../lib/location'
import type { DistanceUnit } from '../lib/discoverySettings'
import { getAuthToken, getSessionId, setAuthToken } from '../lib/session'

export type AuthProviderName = 'google' | 'apple' | 'email' | 'phone'

export type AuthUser = {
  id: string
  displayName: string | null
  email: string | null
  phone: string | null
  providers: AuthProviderName[]
}

export type AuthProviders = {
  google: boolean
  apple: boolean
  email: boolean
  phone: boolean
}

export type AuthResult = {
  token: string
  user: AuthUser
}

/** Relative `/api` uses the Vite dev proxy. On Vercel, set `VITE_API_BASE` to your API origin + `/api` (e.g. `https://your-service.onrender.com/api`). */
const API_BASE = (import.meta.env.VITE_API_BASE ?? '/api').replace(/\/$/, '')

function apiErrorHint(status: number, body: string) {
  if (import.meta.env.PROD && API_BASE === '/api') {
    return 'Server API is not deployed for this site. Set VITE_API_BASE on Vercel to your backend URL (see .env.example).'
  }
  if (status === 404 && body.trimStart().startsWith('<')) {
    return 'API returned a web page instead of JSON—check VITE_API_BASE and that the backend is running.'
  }
  return `Request failed (${status}).`
}

/** Free-tier hosts (e.g. Render) can take 30–90s to answer the first request after sleep. */
const REQUEST_TIMEOUT_MS = 120_000

/**
 * Release builds call an absolute API URL, so Capacitor's HTTP patch sends them
 * through URLSession. That cache was replaying a discover response full of the
 * built-in sample events. Debug and the website use a relative `/api` URL, which
 * skips the patch. Prefer the original fetch, and never store GET responses.
 */
const apiFetch: typeof fetch = (input, init) => {
  const capFetch = (globalThis as { CapacitorWebFetch?: typeof fetch }).CapacitorWebFetch
  return (capFetch ?? fetch)(input, init)
}

type RequestOptions = RequestInit & { auth?: boolean }

async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  const { auth = true, ...rest } = options ?? {}
  const method = (rest.method ?? 'GET').toUpperCase()
  const bust = method === 'GET' ? `${path.includes('?') ? '&' : '?'}_=${Date.now()}` : ''
  const token = auth ? getAuthToken() : null
  const headers = new Headers(rest.headers)
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const response = await apiFetch(`${API_BASE}${path}${bust}`, {
    ...rest,
    headers,
    cache: 'no-store',
    signal: rest.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await response.text()
  if (!response.ok) {
    if (text.trimStart().startsWith('{')) {
      try {
        const body = JSON.parse(text) as { message?: string }
        if (response.status === 401 && token && body.message === 'Sign in again.') {
          setAuthToken(null)
        }
        throw new Error(body.message ?? apiErrorHint(response.status, text))
      } catch (e) {
        if (e instanceof Error && !(e instanceof SyntaxError)) throw e
      }
    }
    throw new Error(apiErrorHint(response.status, text))
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(
      'Invalid JSON from API. On Vercel, set VITE_API_BASE to your Express server (URL must end with `/api`, same paths as locally).',
    )
  }
}

const swipeTarget = (eventIds: string | string[]) =>
  typeof eventIds === 'string' ? { eventId: eventIds } : { eventIds }

export const api = {
  getPreferences: (sessionId: string) =>
    // `onboarded` is missing from older servers: fall back to having categories.
    request<{ preferences: EventCategory[]; onboarded?: boolean }>(`/preferences/${sessionId}`),

  savePreferences: (sessionId: string, categories: EventCategory[]) =>
    request<{ success: boolean }>('/preferences', {
      method: 'POST',
      body: JSON.stringify({ sessionId, categories }),
    }),

  resetAccount: (sessionId: string) =>
    request<{ success: boolean }>('/account/reset', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),

  syncEvents: (
    sessionId: string,
    location: StoredLocation | null,
    radius: number,
    unit: DistanceUnit,
    /** Skip the server's 30-minute cache and call the event providers again. */
    force = false,
  ) =>
    request<{ success: boolean; imported: number; cached?: boolean }>('/events/sync', {
      method: 'POST',
      body: JSON.stringify({ sessionId, location: location ?? {}, radius, unit, force }),
    }),

  discoverEvents: (
    sessionId: string,
    location: StoredLocation | null,
    radius: number,
    unit: DistanceUnit,
  ) => {
    const params = new URLSearchParams({ sessionId, radius: String(radius), unit })
    if (location?.latitude != null) params.set('latitude', String(location.latitude))
    if (location?.longitude != null) params.set('longitude', String(location.longitude))
    return request<{ events: EventItem[] }>(`/events/discover?${params.toString()}`)
  },

  /** One swipe. Pass several ids for the showings of one event a user picked. */
  submitInteraction: (
    sessionId: string,
    eventIds: string | string[],
    action: 'like' | 'dislike',
  ) =>
    request<{ success: boolean }>('/interactions', {
      method: 'POST',
      body: JSON.stringify({ sessionId, ...swipeTarget(eventIds), action }),
    }),

  undoInteraction: (sessionId: string, eventIds: string | string[], action: 'like' | 'dislike') =>
    request<{ success: boolean; removed: number }>('/interactions/undo', {
      method: 'POST',
      body: JSON.stringify({ sessionId, ...swipeTarget(eventIds), action }),
    }),

  setAttendance: (sessionId: string, eventId: string, status: 'attended' | 'missed') =>
    request<{ success: boolean }>('/attendance', {
      method: 'POST',
      body: JSON.stringify({ sessionId, eventId, status }),
    }),

  getMyEvents: (sessionId: string) =>
    request<{ events: EventItem[] }>(`/my-events?sessionId=${encodeURIComponent(sessionId)}`),

  authProviders: () => request<AuthProviders>('/auth/providers'),

  authMe: () => request<{ user: AuthUser }>('/auth/me'),

  logout: () =>
    request<{ success: boolean }>('/auth/logout', { method: 'POST', body: '{}' }),

  signInGoogle: (idToken: string, link: boolean) =>
    request<AuthResult>(link ? '/auth/link/google' : '/auth/google', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ idToken, guestSessionId: getSessionId() }),
    }),

  signInApple: (idToken: string, fullName: string | null, link: boolean) =>
    request<AuthResult>(link ? '/auth/link/apple' : '/auth/apple', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ idToken, fullName, guestSessionId: getSessionId() }),
    }),

  startEmail: (email: string, link: boolean) =>
    request<{ sent: boolean }>(link ? '/auth/link/email' : '/auth/email/start', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ email }),
    }),

  verifyEmail: (body: { email?: string; code?: string; token?: string }, link: boolean) =>
    request<AuthResult>('/auth/email/verify', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ ...body, guestSessionId: getSessionId() }),
    }),

  startPhone: (phone: string, link: boolean) =>
    request<{ sent: boolean }>(link ? '/auth/link/phone' : '/auth/phone/start', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ phone }),
    }),

  verifyPhone: (phone: string, code: string, link: boolean) =>
    request<AuthResult>('/auth/phone/verify', {
      method: 'POST',
      auth: link,
      body: JSON.stringify({ phone, code, guestSessionId: getSessionId() }),
    }),

  /** Saved events that ended in the last 14 days, newest first. */
  getPastEvents: (sessionId: string) =>
    request<{ events: EventItem[] }>(`/my-events/past?sessionId=${encodeURIComponent(sessionId)}`),
}
