import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { all, get, run } from './db.js'

const CODE_MS = 10 * 60 * 1000
const LINK_MS = 15 * 60 * 1000
const SESSION_MS = 30 * 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MAX_ATTEMPTS = 5
const EMAIL_PROVIDERS = ['google', 'apple', 'email']
/** Guest ids from src/lib/session.ts. User ids are `usr_...` and are never merged in. */
const GUEST_ID = /^today_\d+_[a-z0-9]+$/

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const configuredList = (name) =>
  (process.env[name] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)

export const providerFlags = () => {
  const ready = Boolean(process.env.AUTH_SECRET?.trim())
  return {
    google: ready && (configuredList('GOOGLE_CLIENT_ID').length > 0 || configuredList('GOOGLE_IOS_CLIENT_ID').length > 0),
    apple: ready && (configuredList('APPLE_SERVICES_ID').length > 0 || configuredList('APPLE_BUNDLE_ID').length > 0),
    email:
      ready &&
      Boolean(
        process.env.RESEND_API_KEY?.trim() &&
          process.env.EMAIL_FROM?.trim() &&
          process.env.PUBLIC_APP_URL?.trim(),
      ),
    phone:
      ready &&
      Boolean(
        process.env.TWILIO_ACCOUNT_SID?.trim() &&
          process.env.TWILIO_AUTH_TOKEN?.trim() &&
          process.env.TWILIO_FROM?.trim(),
      ),
  }
}

const requireSecret = () => {
  if (!process.env.AUTH_SECRET?.trim()) throw new HttpError(503, 'Sign-in is not configured.')
}

const digestHex = (value) =>
  createHmac('sha256', process.env.AUTH_SECRET.trim()).update(value).digest('hex')

const hexMatch = (storedHex, candidate) => {
  const expected = Buffer.from(storedHex, 'hex')
  const actual = Buffer.from(digestHex(candidate), 'hex')
  if (expected.length === 0 || expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

/** A second check of a code or link that just succeeded should sign in, not look like a failure. */
const REPLAY_MS = 2 * 60 * 1000
const replays = new Map()

const rememberReplay = (key, userId, destination) => {
  replays.set(key, { userId: userId ?? null, destination: destination ?? null, expires: Date.now() + REPLAY_MS })
  if (replays.size <= 500) return
  const now = Date.now()
  for (const [name, entry] of replays) {
    if (entry.expires <= now) replays.delete(name)
  }
}

const recallReplay = (key) => {
  const entry = replays.get(key)
  if (!entry) return null
  if (entry.expires <= Date.now()) {
    replays.delete(key)
    return null
  }
  return entry
}

const googleAudiences = () => [...new Set([...configuredList('GOOGLE_CLIENT_ID'), ...configuredList('GOOGLE_IOS_CLIENT_ID')])]

/** Website Services ID, plus the Capacitor app id and the iOS target's bundle id. */
const appleAudiences = () =>
  [...new Set([...configuredList('APPLE_SERVICES_ID'), ...configuredList('APPLE_BUNDLE_ID'), 'com.apotb.today', 'com.wdul.today'])]

let googleJwks
let appleJwks
const googleKeys = () => {
  googleJwks ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
  return googleJwks
}
const appleKeys = () => {
  appleJwks ??= createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'))
  return appleJwks
}

const clientIp = (req) => req.ip || 'unknown'

const buckets = new Map()

const takeLimit = (key, limit, windowMs) => {
  const now = Date.now()
  const prev = (buckets.get(key) ?? []).filter((t) => now - t < windowMs)
  if (prev.length >= limit) {
    buckets.set(key, prev)
    return false
  }
  prev.push(now)
  buckets.set(key, prev)
  if (buckets.size > 5000) {
    for (const [name, times] of buckets) {
      if (times.every((t) => now - t >= windowMs)) buckets.delete(name)
    }
  }
  return true
}

const assertSendAllowed = (kind, ip, destination) => {
  const limited =
    kind === 'sms'
      ? !takeLimit(`sms:dest:${destination}`, 3, HOUR_MS) ||
        !takeLimit(`sms:ip:${ip}`, 5, HOUR_MS) ||
        !takeLimit('sms:global', 30, HOUR_MS)
      : !takeLimit(`email:dest:${destination}`, 5, HOUR_MS) || !takeLimit(`email:ip:${ip}`, 20, HOUR_MS)
  if (limited) throw new HttpError(429, 'Wait a bit before requesting another code.')
}

export const normalizeEmail = (value) => {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new HttpError(400, 'Enter a valid email address.')
  }
  return email
}

/** 10-digit numbers are treated as US. Anything else must already include a country code. */
export const normalizePhone = (value) => {
  const raw = typeof value === 'string' ? value.trim() : ''
  const hasPlus = raw.startsWith('+')
  const digits = raw.replace(/\D/g, '')
  let phone
  if (hasPlus) phone = `+${digits}`
  else if (digits.length === 10) phone = `+1${digits}`
  else if (digits.length === 11 && digits.startsWith('1')) phone = `+${digits}`
  else phone = `+${digits}`
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new HttpError(400, 'Enter a valid phone number.')
  return phone
}

const clipName = (value) => {
  const name = typeof value === 'string' ? value.trim() : ''
  return name ? name.slice(0, 80) : null
}

const isUniqueError = (error) => /UNIQUE/i.test(error?.message ?? '')

const insertIdentity = async ({ userId, provider, subject, email, phone }) => {
  try {
    await run(
      `INSERT INTO auth_identities (user_id, provider, provider_subject, email, phone, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, provider, subject, email ?? null, phone ?? null, new Date().toISOString()],
    )
  } catch (error) {
    if (!isUniqueError(error)) throw error
    const row = await get(
      `SELECT user_id FROM auth_identities WHERE provider = ? AND provider_subject = ?`,
      [provider, subject],
    )
    if (!row || row.user_id !== userId) {
      throw new HttpError(409, 'That sign-in is already used by another account.')
    }
  }
}

const fillUserProfile = async (userId, { email, phone, displayName }) => {
  const user = await get(`SELECT display_name, email, phone FROM users WHERE id = ?`, [userId])
  if (!user) return
  const nextName = user.display_name || displayName || null
  const nextEmail = user.email || email || null
  const nextPhone = user.phone || phone || null
  if (nextName === user.display_name && nextEmail === user.email && nextPhone === user.phone) return
  await run(`UPDATE users SET display_name = ?, email = ?, phone = ? WHERE id = ?`, [
    nextName,
    nextEmail,
    nextPhone,
    userId,
  ])
}

const emailOwnedBySomeoneElse = async (email, userId) => {
  if (!email) return false
  const other = await get(
    `SELECT user_id FROM auth_identities
     WHERE email = ? AND provider IN ('google', 'apple', 'email') AND user_id != ?`,
    [email, userId],
  )
  return Boolean(other)
}

/**
 * Attach this provider to an existing user, or find/create one.
 * Google, Apple, and email with the same verified address share a user.
 * A phone number does not.
 */
const upsertIdentity = async ({ provider, subject, email, phone, displayName, linkUserId }) => {
  const existing = await get(
    `SELECT user_id FROM auth_identities WHERE provider = ? AND provider_subject = ?`,
    [provider, subject],
  )

  if (linkUserId) {
    if (existing && existing.user_id !== linkUserId) {
      throw new HttpError(409, 'That sign-in is already used by another account.')
    }
    if (EMAIL_PROVIDERS.includes(provider) && (await emailOwnedBySomeoneElse(email, linkUserId))) {
      throw new HttpError(409, 'That sign-in is already used by another account.')
    }
    if (!existing) await insertIdentity({ userId: linkUserId, provider, subject, email, phone })
    await fillUserProfile(linkUserId, { email, phone, displayName })
    return linkUserId
  }

  if (existing) {
    await fillUserProfile(existing.user_id, { email, phone, displayName })
    return existing.user_id
  }

  if (email && EMAIL_PROVIDERS.includes(provider)) {
    const match = await get(
      `SELECT user_id FROM auth_identities
       WHERE email = ? AND provider IN ('google', 'apple', 'email')
       ORDER BY created_at ASC LIMIT 1`,
      [email],
    )
    if (match) {
      await insertIdentity({ userId: match.user_id, provider, subject, email, phone })
      await fillUserProfile(match.user_id, { email, phone, displayName })
      return match.user_id
    }
  }

  const userId = `usr_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`
  await run(
    `INSERT INTO users (id, display_name, email, phone, created_at) VALUES (?, ?, ?, ?, ?)`,
    [
      userId,
      displayName ?? null,
      provider === 'phone' ? null : (email ?? null),
      phone ?? null,
      new Date().toISOString(),
    ],
  )
  await insertIdentity({ userId, provider, subject, email, phone })
  return userId
}

const publicUser = async (userId) => {
  const user = await get(`SELECT id, display_name, email, phone FROM users WHERE id = ?`, [userId])
  if (!user) throw new HttpError(401, 'Sign in again.')
  const identities = await all(
    `SELECT provider FROM auth_identities WHERE user_id = ? ORDER BY created_at ASC`,
    [userId],
  )
  return {
    id: user.id,
    displayName: user.display_name,
    email: user.email,
    phone: user.phone,
    providers: identities.map((row) => row.provider),
  }
}

const createSession = async (userId) => {
  const token = randomBytes(32).toString('base64url')
  const now = new Date()
  await run(
    `INSERT INTO auth_sessions (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)`,
    [userId, digestHex(token), new Date(now.getTime() + SESSION_MS).toISOString(), now.toISOString()],
  )
  return token
}

const userIdForToken = async (token) => {
  if (!process.env.AUTH_SECRET?.trim() || !token) return null
  const hash = digestHex(token)
  const row = await get(`SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ?`, [hash])
  if (!row) return null
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    await run(`DELETE FROM auth_sessions WHERE token_hash = ?`, [hash])
    return null
  }
  return row.user_id
}

/**
 * Signed-in user id from `Authorization: Bearer`, or null when the request is a guest.
 * Data routes reject an expired token. Sign-in routes pass `invalid: 'guest'` so a
 * stale token does not block signing in again.
 */
export const userIdFromRequest = async (req, { invalid = 'throw' } = {}) => {
  const header = req.get('authorization') ?? ''
  if (!header) return null
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (!match) {
    if (invalid === 'guest') return null
    throw new HttpError(401, 'Sign in again.')
  }
  const userId = await userIdForToken(match[1])
  if (!userId) {
    if (invalid === 'guest') return null
    throw new HttpError(401, 'Sign in again.')
  }
  return userId
}

/**
 * The id that owns preferences and swipes. A valid bearer token wins over any
 * session id the client sent. Guests keep passing their local session id.
 */
export const actingId = async (req, claimed) => {
  const userId = await userIdFromRequest(req)
  if (userId) return userId
  const id = `${claimed ?? ''}`.trim()
  if (!id) throw new HttpError(400, 'sessionId is required')
  return id
}

export const mergeGuestIntoUser = async (guestSessionId, userId) => {
  if (!guestSessionId || guestSessionId === userId || !GUEST_ID.test(guestSessionId)) return

  const guestPrefs = await all(
    `SELECT category, weight FROM user_preferences WHERE session_id = ?`,
    [guestSessionId],
  )
  for (const pref of guestPrefs) {
    const existing = await get(
      `SELECT weight FROM user_preferences WHERE session_id = ? AND category = ?`,
      [userId, pref.category],
    )
    if (!existing) {
      await run(
        `INSERT INTO user_preferences (session_id, category, weight, updated_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        [userId, pref.category, pref.weight],
      )
    } else if (pref.weight > existing.weight) {
      await run(
        `UPDATE user_preferences SET weight = ?, updated_at = CURRENT_TIMESTAMP
         WHERE session_id = ? AND category = ?`,
        [pref.weight, userId, pref.category],
      )
    }
  }
  await run(`DELETE FROM user_preferences WHERE session_id = ?`, [guestSessionId])

  const guestSwipes = await all(
    `SELECT event_id, action, created_at FROM user_interactions WHERE session_id = ?`,
    [guestSessionId],
  )
  const accountSwiped = new Set(
    (
      await all(
        `SELECT event_id FROM user_interactions
         WHERE session_id = ? AND action IN ('like', 'dislike')`,
        [userId],
      )
    ).map((row) => row.event_id),
  )
  for (const swipe of guestSwipes) {
    if (
      (swipe.action === 'like' || swipe.action === 'dislike') &&
      accountSwiped.has(swipe.event_id)
    ) {
      continue
    }
    await run(
      `INSERT OR IGNORE INTO user_interactions (session_id, event_id, action, created_at)
       VALUES (?, ?, ?, ?)`,
      [userId, swipe.event_id, swipe.action, swipe.created_at],
    )
  }
  await run(`DELETE FROM user_interactions WHERE session_id = ?`, [guestSessionId])

  const guestAttendance = await all(
    `SELECT event_id, status, updated_at FROM user_event_attendance WHERE session_id = ?`,
    [guestSessionId],
  )
  for (const row of guestAttendance) {
    const existing = await get(
      `SELECT status FROM user_event_attendance WHERE session_id = ? AND event_id = ?`,
      [userId, row.event_id],
    )
    if (existing) continue
    await run(
      `INSERT INTO user_event_attendance (session_id, event_id, status, updated_at)
       VALUES (?, ?, ?, ?)`,
      [userId, row.event_id, row.status, row.updated_at],
    )
  }
  await run(`DELETE FROM user_event_attendance WHERE session_id = ?`, [guestSessionId])

  const scores = await all(`SELECT tag, score FROM user_tag_scores WHERE session_id = ?`, [guestSessionId])
  for (const row of scores) {
    await run(
      `INSERT INTO user_tag_scores (session_id, tag, score) VALUES (?, ?, ?)
       ON CONFLICT(session_id, tag) DO UPDATE SET score = score + excluded.score`,
      [userId, row.tag, row.score],
    )
  }
  await run(`DELETE FROM user_tag_scores WHERE session_id = ?`, [guestSessionId])

  const answers = await all(
    `SELECT question_id, answer, categories_json, tags_json, created_at
     FROM user_questionnaire_answers WHERE session_id = ?`,
    [guestSessionId],
  )
  for (const row of answers) {
    await run(
      `INSERT OR IGNORE INTO user_questionnaire_answers
         (session_id, question_id, answer, categories_json, tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, row.question_id, row.answer, row.categories_json, row.tags_json, row.created_at],
    )
  }
  await run(`DELETE FROM user_questionnaire_answers WHERE session_id = ?`, [guestSessionId])
}

const finishAuth = async ({ provider, subject, email, phone, displayName, guestSessionId, linkUserId }) => {
  requireSecret()
  const userId = await upsertIdentity({ provider, subject, email, phone, displayName, linkUserId })
  if (guestSessionId) await mergeGuestIntoUser(guestSessionId, userId)
  const token = await createSession(userId)
  return { token, user: await publicUser(userId) }
}

const verifyGoogle = async (idToken) => {
  if (!providerFlags().google) throw new HttpError(503, 'Google sign-in is not configured.')
  let payload
  try {
    const result = await jwtVerify(idToken, googleKeys(), {
      issuer: ['https://accounts.google.com', 'accounts.google.com'],
      audience: googleAudiences(),
    })
    payload = result.payload
  } catch {
    throw new HttpError(401, 'Google sign-in could not be verified.')
  }
  if (payload.email_verified !== true) throw new HttpError(401, 'Google did not confirm that email.')
  const subject = typeof payload.sub === 'string' ? payload.sub : ''
  if (!subject) throw new HttpError(401, 'Google sign-in could not be verified.')
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null
  return { subject, email, displayName: clipName(payload.name) }
}

const verifyApple = async (idToken) => {
  if (!providerFlags().apple) throw new HttpError(503, 'Apple sign-in is not configured.')
  let payload
  try {
    const result = await jwtVerify(idToken, appleKeys(), {
      issuer: 'https://appleid.apple.com',
      audience: appleAudiences(),
    })
    payload = result.payload
  } catch {
    throw new HttpError(401, 'Apple sign-in could not be verified.')
  }
  const subject = typeof payload.sub === 'string' ? payload.sub : ''
  if (!subject) throw new HttpError(401, 'Apple sign-in could not be verified.')
  const verified = payload.email_verified === true || payload.email_verified === 'true'
  const email = verified && typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : null
  return { subject, email }
}

const createChallenge = async ({ channel, destination, userId, withLink }) => {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const linkToken = withLink ? randomBytes(32).toString('base64url') : null
  const now = new Date()
  const expires = new Date(now.getTime() + (withLink ? LINK_MS : CODE_MS))
  await run(`DELETE FROM auth_challenges WHERE channel = ? AND destination = ?`, [channel, destination])
  await run(
    `INSERT INTO auth_challenges
       (channel, destination, code_hash, link_hash, user_id, expires_at, attempts, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      channel,
      destination,
      digestHex(code),
      linkToken ? digestHex(linkToken) : null,
      userId ?? null,
      expires.toISOString(),
      now.toISOString(),
    ],
  )
  return { code, linkToken }
}

const dropChallenge = async (channel, destination) => {
  await run(`DELETE FROM auth_challenges WHERE channel = ? AND destination = ?`, [channel, destination])
}

const sendEmail = async (to, code, link) => {
  const from = process.env.EMAIL_FROM?.trim()
  const key = process.env.RESEND_API_KEY?.trim()
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: 'Your Today sign-in code',
      text: `Your Today sign-in code is ${code}. It expires in 10 minutes.\n\nOr open this link:\n${link}\n\nIf you didn't ask to sign in, you can ignore this email.`,
    }),
  })
  if (!response.ok) {
    console.error('Email send failed', response.status)
    throw new HttpError(502, 'Could not send the sign-in email.')
  }
}

const sendSms = async (to, code) => {
  const sid = process.env.TWILIO_ACCOUNT_SID.trim()
  const token = process.env.TWILIO_AUTH_TOKEN.trim()
  const from = process.env.TWILIO_FROM.trim()
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        To: to,
        From: from,
        Body: `Your Today sign-in code is ${code}. It expires in 10 minutes.`,
      }),
    },
  )
  if (!response.ok) {
    console.error('SMS send failed', response.status)
    throw new HttpError(502, 'Could not send the text message.')
  }
}

const readIdToken = (body) => {
  const idToken = typeof body?.idToken === 'string' ? body.idToken.trim() : ''
  if (!idToken) throw new HttpError(400, 'Missing sign-in token.')
  return idToken
}

const readGuest = (body) => {
  const guest = typeof body?.guestSessionId === 'string' ? body.guestSessionId.trim() : ''
  return guest || null
}

const startEmail = async (req, linkUserId) => {
  requireSecret()
  if (!providerFlags().email) throw new HttpError(503, 'Email sign-in is not configured.')
  const email = normalizeEmail(req.body?.email)
  assertSendAllowed('email', clientIp(req), email)
  const { code, linkToken } = await createChallenge({
    channel: 'email',
    destination: email,
    userId: linkUserId,
    withLink: true,
  })
  const origin = process.env.PUBLIC_APP_URL.trim().replace(/\/$/, '')
  try {
    await sendEmail(email, code, `${origin}/auth/email?token=${encodeURIComponent(linkToken)}`)
  } catch (error) {
    await dropChallenge('email', email)
    throw error
  }
}

const startPhone = async (req, linkUserId) => {
  requireSecret()
  if (!providerFlags().phone) throw new HttpError(503, 'Phone sign-in is not configured.')
  const phone = normalizePhone(req.body?.phone)
  assertSendAllowed('sms', clientIp(req), phone)
  const { code } = await createChallenge({
    channel: 'phone',
    destination: phone,
    userId: linkUserId,
    withLink: false,
  })
  try {
    await sendSms(phone, code)
  } catch (error) {
    await dropChallenge('phone', phone)
    throw error
  }
}

const verifyCode = async ({ channel, destination, code }) => {
  const codeKey = `${channel}:${destination}:${digestHex(code)}`
  const replayed = recallReplay(codeKey)
  if (replayed) return replayed.userId
  const row = await get(
    `SELECT id, code_hash, user_id, expires_at, attempts, created_at
     FROM auth_challenges WHERE channel = ? AND destination = ?
     ORDER BY created_at DESC LIMIT 1`,
    [channel, destination],
  )
  if (!row) throw new HttpError(401, 'That code is wrong or expired.')
  const expired =
    new Date(row.expires_at).getTime() <= Date.now() ||
    new Date(row.created_at).getTime() + CODE_MS <= Date.now()
  if (expired) {
    await run(`DELETE FROM auth_challenges WHERE id = ?`, [row.id])
    throw new HttpError(401, 'That code is wrong or expired.')
  }
  const attempts = Number(row.attempts) + 1
  await run(`UPDATE auth_challenges SET attempts = ? WHERE id = ?`, [attempts, row.id])
  if (attempts > MAX_ATTEMPTS) {
    await run(`DELETE FROM auth_challenges WHERE id = ?`, [row.id])
    throw new HttpError(401, 'Too many attempts. Request a new code.')
  }
  if (!row.code_hash || !hexMatch(row.code_hash, code)) {
    throw new HttpError(401, 'That code is wrong or expired.')
  }
  rememberReplay(codeKey, row.user_id ?? null, destination)
  await dropChallenge(channel, destination)
  return row.user_id ?? null
}

const verifyLink = async (token) => {
  const linkKey = `link:${digestHex(token)}`
  const replayed = recallReplay(linkKey)
  if (replayed) return { destination: replayed.destination, userId: replayed.userId }
  const row = await get(
    `SELECT channel, destination, code_hash, user_id, expires_at FROM auth_challenges WHERE link_hash = ?`,
    [digestHex(token)],
  )
  if (!row || row.channel !== 'email' || new Date(row.expires_at).getTime() <= Date.now()) {
    throw new HttpError(401, 'That sign-in link is wrong or expired.')
  }
  rememberReplay(linkKey, row.user_id ?? null, row.destination)
  if (row.code_hash) rememberReplay(`email:${row.destination}:${row.code_hash}`, row.user_id ?? null, row.destination)
  await dropChallenge(row.channel, row.destination)
  return { destination: row.destination, userId: row.user_id ?? null }
}

const bearerToken = (req) => {
  const header = req.get('authorization') ?? ''
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  return match?.[1] ?? null
}

const handle = (fn) => async (req, res, next) => {
  try {
    await fn(req, res)
  } catch (error) {
    next(error)
  }
}

const signInGoogle = async (req, linkUserId) => {
  const claims = await verifyGoogle(readIdToken(req.body))
  return finishAuth({
    provider: 'google',
    subject: claims.subject,
    email: claims.email,
    phone: null,
    displayName: claims.displayName,
    guestSessionId: readGuest(req.body),
    linkUserId,
  })
}

const signInApple = async (req, linkUserId) => {
  const claims = await verifyApple(readIdToken(req.body))
  return finishAuth({
    provider: 'apple',
    subject: claims.subject,
    email: claims.email,
    phone: null,
    displayName: clipName(req.body?.fullName) ?? null,
    guestSessionId: readGuest(req.body),
    linkUserId,
  })
}

const verifyEmail = async (req) => {
  requireSecret()
  const requestUserId = await userIdFromRequest(req, { invalid: 'guest' })
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
  let destination
  let challengeUserId = null
  if (token) {
    const link = await verifyLink(token)
    destination = link.destination
    challengeUserId = link.userId
  } else {
    destination = normalizeEmail(req.body?.email)
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''
    if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code.')
    challengeUserId = await verifyCode({ channel: 'email', destination, code })
  }
  if (challengeUserId && requestUserId && challengeUserId !== requestUserId) {
    throw new HttpError(409, 'This code was sent for a different account.')
  }
  return finishAuth({
    provider: 'email',
    subject: destination,
    email: destination,
    phone: null,
    displayName: null,
    guestSessionId: readGuest(req.body),
    linkUserId: challengeUserId || requestUserId,
  })
}

const verifyPhone = async (req) => {
  requireSecret()
  const requestUserId = await userIdFromRequest(req, { invalid: 'guest' })
  const phone = normalizePhone(req.body?.phone)
  const code = typeof req.body?.code === 'string' ? req.body.code.trim() : ''
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, 'Enter the 6-digit code.')
  const challengeUserId = await verifyCode({ channel: 'phone', destination: phone, code })
  if (challengeUserId && requestUserId && challengeUserId !== requestUserId) {
    throw new HttpError(409, 'This code was sent for a different account.')
  }
  return finishAuth({
    provider: 'phone',
    subject: phone,
    email: null,
    phone,
    displayName: null,
    guestSessionId: readGuest(req.body),
    linkUserId: challengeUserId || requestUserId,
  })
}

export const mountAuth = (app) => {
  app.get(
    '/api/auth/providers',
    handle(async (_req, res) => {
      res.json(providerFlags())
    }),
  )

  app.get(
    '/api/auth/me',
    handle(async (req, res) => {
      const userId = await userIdFromRequest(req)
      if (!userId) throw new HttpError(401, 'Sign in again.')
      res.json({ user: await publicUser(userId) })
    }),
  )

  app.post(
    '/api/auth/logout',
    handle(async (req, res) => {
      requireSecret()
      const token = bearerToken(req)
      if (!token) throw new HttpError(401, 'Sign in again.')
      await run(`DELETE FROM auth_sessions WHERE token_hash = ?`, [digestHex(token)])
      res.json({ success: true })
    }),
  )

  app.post(
    '/api/auth/google',
    handle(async (req, res) => {
      const linkUserId = await userIdFromRequest(req, { invalid: 'guest' })
      res.json(await signInGoogle(req, linkUserId))
    }),
  )

  app.post(
    '/api/auth/apple',
    handle(async (req, res) => {
      const linkUserId = await userIdFromRequest(req, { invalid: 'guest' })
      res.json(await signInApple(req, linkUserId))
    }),
  )

  app.post(
    '/api/auth/email/start',
    handle(async (req, res) => {
      await startEmail(req, await userIdFromRequest(req, { invalid: 'guest' }))
      res.json({ sent: true })
    }),
  )

  app.post(
    '/api/auth/email/verify',
    handle(async (req, res) => {
      res.json(await verifyEmail(req))
    }),
  )

  app.post(
    '/api/auth/phone/start',
    handle(async (req, res) => {
      await startPhone(req, await userIdFromRequest(req, { invalid: 'guest' }))
      res.json({ sent: true })
    }),
  )

  app.post(
    '/api/auth/phone/verify',
    handle(async (req, res) => {
      res.json(await verifyPhone(req))
    }),
  )

  app.post(
    '/api/auth/link/:provider',
    handle(async (req, res) => {
      const userId = await userIdFromRequest(req)
      if (!userId) throw new HttpError(401, 'Sign in again.')
      const provider = req.params.provider
      if (provider === 'google') {
        res.json(await signInGoogle(req, userId))
        return
      }
      if (provider === 'apple') {
        res.json(await signInApple(req, userId))
        return
      }
      if (provider === 'email') {
        await startEmail(req, userId)
        res.json({ sent: true })
        return
      }
      if (provider === 'phone') {
        await startPhone(req, userId)
        res.json({ sent: true })
        return
      }
      throw new HttpError(404, 'Unknown sign-in method.')
    }),
  )
}
