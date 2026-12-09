import './env.js'
import express from 'express'
import cors from 'cors'
import { z } from 'zod'
import { all, get, initDb, refreshSampleEvents, run } from './db.js'
import { actingId, HttpError, mountAuth } from './auth.js'
import { fetchExternalEvents } from './eventsProvider.js'
import { saveEvents } from './eventStore.js'
import { CATEGORY_TAGS } from './categoryTags.js'
import { haversineMiles, toMiles } from './geo.js'
import { findVanishedEventIds } from './vanishedEvents.js'
import { buildEventIcs } from './calendarIcs.js'
import { mixInExploration, stableRandom } from './feedOrder.js'
import {
  adjustTasteScores,
  attendanceTasteDelta,
  parseTags,
  swipeTasteDelta,
  tasteSignals,
} from './taste.js'

const app = express()
const port = Number(process.env.PORT) || 4000

// Render (and other hosts) sit behind one proxy. req.ip is used to rate-limit sign-in codes.
app.set('trust proxy', 1)
app.use(cors())
app.use(express.json())
mountAuth(app)

// The iOS release app fetches the API through URLSession. Without this, a GET
// discover response can be stored and replayed, which keeps showing the sample
// events after a real sync. The website and the debug app do not use that cache.
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store')
  next()
})

// Single source of truth for category ids on the server (must match CATEGORY_OPTIONS in
// src/types/models.ts on the frontend).
const categories = Object.keys(CATEGORY_TAGS)

// An empty list means "no preference": the feed starts random and learns from swipes.
const preferenceSchema = z.object({
  sessionId: z.string().min(1),
  categories: z.array(z.enum(categories)),
})

/** Feed boost for an event in a category the user picked during onboarding. */
const PREFERENCE_BONUS = 100

const resetAccountSchema = z.object({
  sessionId: z.string().min(1),
})

// One swipe. `eventIds` covers several showings of the same event at once (the
// showings a user picked when liking it); `eventId` is a single event.
const interactionSchema = z
  .object({
    sessionId: z.string().min(1),
    eventId: z.string().min(1).optional(),
    eventIds: z.array(z.string().min(1)).min(1).max(50).optional(),
    action: z.enum(['like', 'dislike']),
  })
  .refine((body) => body.eventId || body.eventIds, { message: 'eventId or eventIds is required' })

const swipedEventIds = (parsed) => Array.from(new Set(parsed.eventIds ?? [parsed.eventId]))

const attendanceSchema = z.object({
  sessionId: z.string().min(1),
  eventId: z.string().min(1),
  status: z.enum(['attended', 'missed']),
})

const optionalFiniteNumber = z.preprocess((val) => {
  if (val == null || val === '') return undefined
  const n = Number(val)
  return Number.isFinite(n) ? n : undefined
}, z.number().optional())

const locationSchema = z.object({
  latitude: optionalFiniteNumber,
  longitude: optionalFiniteNumber,
})

/** Larger requested radii are reduced to this instead of being rejected. */
const MAX_RADIUS = 200

const syncSchema = z.object({
  sessionId: z.string().min(1).optional(),
  location: locationSchema.optional(),
  radius: z
    .number()
    .nonnegative()
    .transform((r) => Math.min(r, MAX_RADIUS))
    .optional(),
  unit: z.enum(['miles', 'km']).optional(),
  force: z.boolean().optional(),
})

/** How long a synced area's events are reused before the providers are called again. */
const SYNC_FRESH_MS = 30 * 60 * 1000

/*
 * Limits on calls to Ticketmaster, which has a daily request quota. Without them,
 * anyone could call POST /api/events/sync with force: true in a loop (or vary their
 * location to make every call a new area) and use up the quota for everyone.
 * Both limits are in memory, so they reset when the server restarts.
 */
/** One provider fetch per area per minute, even when forced. */
const AREA_FETCH_COOLDOWN_MS = 60 * 1000
/** At most this many provider fetches per hour across all users and areas. */
const MAX_PROVIDER_FETCHES_PER_HOUR = 120
const HOUR_MS = 60 * 60 * 1000

/** area key -> time of the last provider fetch for that area */
const lastAreaFetchAt = new Map()
/** times of provider fetches in the last hour */
let recentProviderFetches = []
/**
 * area key -> provider sync already running. A second caller for the same area
 * waits for this instead of discovering before the import finishes (that race
 * returns the built-in sample events).
 */
const inFlightSyncs = new Map()

/**
 * Returns true and records the fetch if the providers may be called for this area
 * now; returns false if the area was fetched within the cooldown or the hourly
 * budget is used up.
 */
const takeProviderFetch = (areaKey, nowMs = Date.now()) => {
  const last = lastAreaFetchAt.get(areaKey)
  if (last != null && nowMs - last < AREA_FETCH_COOLDOWN_MS) return false

  recentProviderFetches = recentProviderFetches.filter((t) => nowMs - t < HOUR_MS)
  if (recentProviderFetches.length >= MAX_PROVIDER_FETCHES_PER_HOUR) return false

  recentProviderFetches.push(nowMs)
  lastAreaFetchAt.set(areaKey, nowMs)
  // Keep the map small: forget areas fetched longer ago than the cooldown.
  if (lastAreaFetchAt.size > 1000) {
    for (const [key, t] of lastAreaFetchAt) {
      if (nowMs - t >= AREA_FETCH_COOLDOWN_MS) lastAreaFetchAt.delete(key)
    }
  }
  return true
}

/**
 * Identifies a synced area. Coordinates are rounded to 2 decimals (~1 km), so
 * nearby users and small GPS jitter share the same cached sync.
 */
const syncAreaKey = (latitude, longitude, radius, unit) =>
  `${Number(latitude).toFixed(2)},${Number(longitude).toFixed(2)}|${radius}${unit}`

/** Discover / sync / providers: now → 48h ahead */
const FEED_WINDOW_MS = 48 * 60 * 60 * 1000

const getWindow = () => {
  const from = new Date()
  const to = new Date(Date.now() + FEED_WINDOW_MS)
  return { from: from.toISOString(), to: to.toISOString() }
}

/**
 * Saved events for the Events tab: anything that hasn't ended yet (so events already
 * in progress stay visible) and starts within the next 4 days.
 */
const getMyEventsFetchWindow = () => {
  const from = new Date()
  const to = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000)
  return { from: from.toISOString(), to: to.toISOString() }
}

/**
 * Removes external events that have already ended and that no user has swiped on
 * or marked attendance for. Events with interactions are kept so My Events never
 * loses saved events and swipe history keeps counting toward recommendations.
 */
const pruneEndedEvents = () =>
  run(
    `DELETE FROM events
     WHERE ends_at < ?
       AND id NOT LIKE 'seed-%'
       AND id NOT IN (SELECT event_id FROM user_interactions)
       AND id NOT IN (SELECT event_id FROM user_event_attendance)`,
    [new Date().toISOString()],
  )

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

app.get('/api/debug/providers', (_req, res) => {
  res.json({
    ticketmasterConfigured: Boolean(process.env.TICKETMASTER_API_KEY),
  })
})

app.get('/api/preferences/:sessionId', async (req, res, next) => {
  try {
    const sessionId = await actingId(req, req.params.sessionId)
    const prefs = await all(
      `SELECT category, weight FROM user_preferences WHERE session_id = ? ORDER BY weight DESC`,
      [sessionId],
    )
    const finished = await get('SELECT 1 AS done FROM user_onboarding WHERE session_id = ?', [sessionId])
    res.json({
      preferences: prefs.map((p) => p.category),
      // Sessions from before the onboarding table only have their categories to go on.
      onboarded: Boolean(finished) || prefs.length > 0,
    })
  } catch (error) {
    next(error)
  }
})

app.post('/api/preferences', async (req, res, next) => {
  try {
    const parsed = preferenceSchema.parse(req.body)
    const sessionId = await actingId(req, parsed.sessionId)
    await run('DELETE FROM user_preferences WHERE session_id = ?', [sessionId])
    // Every picked category counts the same; the order they were tapped in means nothing.
    for (const category of new Set(parsed.categories)) {
      await run(
        `INSERT INTO user_preferences (session_id, category, weight, updated_at)
         VALUES (?, ?, 1, CURRENT_TIMESTAMP)`,
        [sessionId, category],
      )
    }
    await run('INSERT OR IGNORE INTO user_onboarding (session_id) VALUES (?)', [sessionId])
    res.status(201).json({ success: true })
  } catch (error) {
    next(error)
  }
})

app.post('/api/account/reset', async (req, res, next) => {
  try {
    const parsed = resetAccountSchema.parse(req.body)
    const sessionId = await actingId(req, parsed.sessionId)
    await run('DELETE FROM user_preferences WHERE session_id = ?', [sessionId])
    await run('DELETE FROM user_onboarding WHERE session_id = ?', [sessionId])
    await run('DELETE FROM user_interactions WHERE session_id = ?', [sessionId])
    await run('DELETE FROM user_event_attendance WHERE session_id = ?', [sessionId])
    await run('DELETE FROM user_tag_scores WHERE session_id = ?', [sessionId])
    await run('DELETE FROM user_questionnaire_answers WHERE session_id = ?', [sessionId])
    res.json({ success: true })
  } catch (error) {
    next(error)
  }
})

app.post('/api/attendance', async (req, res, next) => {
  try {
    const parsed = attendanceSchema.parse(req.body)
    const sessionId = await actingId(req, parsed.sessionId)
    const existing = await get(
      `SELECT status FROM user_event_attendance WHERE session_id = ? AND event_id = ?`,
      [sessionId, parsed.eventId],
    )
    if (existing?.status !== parsed.status) {
      const event = await get('SELECT tags FROM events WHERE id = ?', [parsed.eventId])
      const delta = attendanceTasteDelta(parsed.status) - attendanceTasteDelta(existing?.status)
      await adjustTasteScores(sessionId, parseTags(event?.tags), delta)
    }
    await run(
      `INSERT INTO user_event_attendance (session_id, event_id, status, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(session_id, event_id) DO UPDATE SET
         status = excluded.status,
         updated_at = CURRENT_TIMESTAMP`,
      [sessionId, parsed.eventId, parsed.status],
    )
    if (parsed.status === 'attended') {
      await run(
        `INSERT OR IGNORE INTO user_interactions (session_id, event_id, action)
         VALUES (?, ?, 'attended')`,
        [sessionId, parsed.eventId],
      )
    } else {
      // Changing an answer from attended to missed must not leave the attended row behind.
      await run(
        `DELETE FROM user_interactions WHERE session_id = ? AND event_id = ? AND action = 'attended'`,
        [sessionId, parsed.eventId],
      )
    }
    res.status(201).json({ success: true })
  } catch (error) {
    next(error)
  }
})

app.post('/api/interactions', async (req, res, next) => {
  try {
    const parsed = interactionSchema.parse(req.body)
    const sessionId = await actingId(req, parsed.sessionId)
    const ids = swipedEventIds(parsed)
    let changes = 0
    for (const id of ids) {
      const result = await run(
        `INSERT OR IGNORE INTO user_interactions (session_id, event_id, action)
         VALUES (?, ?, ?)`,
        [sessionId, id, parsed.action],
      )
      changes += result.changes
    }
    // Showings of one event share their tags, so a swipe counts once however many
    // showings it covers.
    if (changes > 0) {
      const event = await get('SELECT tags FROM events WHERE id = ?', [ids[0]])
      await adjustTasteScores(sessionId, parseTags(event?.tags), swipeTasteDelta(parsed.action))
    }
    res.status(201).json({ success: true })
  } catch (error) {
    next(error)
  }
})

/** Undo a swipe: removes that like/dislike so the event returns to the feed. */
app.post('/api/interactions/undo', async (req, res, next) => {
  try {
    const parsed = interactionSchema.parse(req.body)
    const sessionId = await actingId(req, parsed.sessionId)
    const ids = swipedEventIds(parsed)
    let removed = 0
    for (const id of ids) {
      const result = await run(
        `DELETE FROM user_interactions WHERE session_id = ? AND event_id = ? AND action = ?`,
        [sessionId, id, parsed.action],
      )
      removed += result.changes
    }
    if (removed > 0) {
      const event = await get('SELECT tags FROM events WHERE id = ?', [ids[0]])
      await adjustTasteScores(sessionId, parseTags(event?.tags), -swipeTasteDelta(parsed.action))
    }
    res.json({ success: true, removed })
  } catch (error) {
    next(error)
  }
})

app.post('/api/events/sync', async (req, res, next) => {
  try {
    const parsed = syncSchema.parse(req.body ?? {})
    const location = locationSchema.parse(parsed.location ?? {})
    const radius = parsed.radius ?? 25
    const unit = parsed.unit ?? 'miles'

    if (
      location.latitude == null ||
      location.longitude == null ||
      !Number.isFinite(Number(location.latitude)) ||
      !Number.isFinite(Number(location.longitude))
    ) {
      res.status(400).json({ message: 'latitude and longitude are required' })
      return
    }

    const areaKey = syncAreaKey(location.latitude, location.longitude, radius, unit)
    if (!parsed.force) {
      const lastSync = await get('SELECT synced_at FROM sync_areas WHERE area_key = ?', [areaKey])
      const ageMs = lastSync ? Date.now() - new Date(lastSync.synced_at).getTime() : Infinity
      if (ageMs < SYNC_FRESH_MS) {
        res.json({ success: true, imported: 0, cached: true })
        return
      }
    }

    // A sync for this area may already be calling Ticketmaster. Wait for it so this
    // request does not discover the feed before those events are stored.
    let pending = inFlightSyncs.get(areaKey)
    if (!pending) {
      // Rate limit (applies to forced syncs too). The feed still loads from the events
      // already stored, so callers just get a cached response.
      if (!takeProviderFetch(areaKey)) {
        res.json({ success: true, imported: 0, cached: true, limited: true })
        return
      }
      pending = (async () => {
        const { events: fetchedEvents, ticketmasterComplete } = await fetchExternalEvents({
          location,
          radius,
          unit,
        })
        const searchedFrom = new Date()
        // Shared events table: never wipe other users' events here. Upsert this area's
        // events and only prune ones that have already ended and nobody saved.
        await pruneEndedEvents()
        await saveEvents(fetchedEvents)
        // Remove saved Ticketmaster events in this area that Ticketmaster no longer lists
        // (cancelled, or an "if necessary" game that wasn't needed). Only after a complete
        // answer, only inside the searched window, and never events someone swiped on or
        // marked attendance for (same rule as pruneEndedEvents).
        if (ticketmasterComplete) {
          const windowStart = new Date(searchedFrom.getTime() + 5 * 60 * 1000).toISOString()
          const windowEnd = new Date(searchedFrom.getTime() + 47 * 60 * 60 * 1000).toISOString()
          const saved = await all(
            `SELECT id, latitude, longitude FROM events
             WHERE id LIKE 'evt_%'
               AND (provider = 'ticketmaster' OR provider IS NULL)
               AND starts_at BETWEEN ? AND ?
               AND id NOT IN (SELECT event_id FROM user_interactions)
               AND id NOT IN (SELECT event_id FROM user_event_attendance)`,
            [windowStart, windowEnd],
          )
          const vanished = findVanishedEventIds(
            saved,
            fetchedEvents.map((event) => event.id),
            { latitude: location.latitude, longitude: location.longitude, radiusMiles: toMiles(radius, unit) },
          )
          for (const id of vanished) await run('DELETE FROM events WHERE id = ?', [id])
        }
        // Providers swallow their own errors and return [], so an empty result might be a
        // failure. Only remember the sync when it actually returned events.
        if (fetchedEvents.length > 0) {
          await run(
            `INSERT INTO sync_areas (area_key, synced_at) VALUES (?, ?)
             ON CONFLICT(area_key) DO UPDATE SET synced_at = excluded.synced_at`,
            [areaKey, new Date().toISOString()],
          )
        }
        return fetchedEvents.length
      })()
      inFlightSyncs.set(areaKey, pending)
      // Clean up on success and on failure. Using .finally() here would create a second
      // promise that rejects with nobody handling it, and Node exits on an unhandled
      // rejection, so one failed sync would take the whole API down. The error itself
      // still reaches every caller through `await pending` below.
      const clearInFlight = () => {
        if (inFlightSyncs.get(areaKey) === pending) inFlightSyncs.delete(areaKey)
      }
      pending.then(clearInFlight, clearInFlight)
    }

    const imported = await pending
    res.json({
      success: true,
      cached: false,
      imported,
      providers: {
        ticketmasterConfigured: Boolean(process.env.TICKETMASTER_API_KEY),
      },
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/events/discover', async (req, res, next) => {
  try {
    const sessionId = await actingId(req, req.query.sessionId)

    const parseNumber = (v) => {
      if (v == null || v === '') return null
      const n = Number(v)
      return Number.isFinite(n) ? n : null
    }
    const userLat = parseNumber(req.query.latitude)
    const userLon = parseNumber(req.query.longitude)
    const hasUserLocation = userLat != null && userLon != null
    const requestedRadius = parseNumber(req.query.radius)
    const radius =
      requestedRadius != null && requestedRadius >= 0 ? Math.min(requestedRadius, MAX_RADIUS) : 25
    const unit = req.query.unit === 'km' ? 'km' : 'miles'
    const radiusMiles = toMiles(radius, unit)

    const { from, to } = getWindow()

    // The events table holds every user's area, so only keep events near this user.
    // Events without coordinates can't be placed, so they're only shown when the
    // request has no location (or they're the built-in sample events).
    const isNearUser = (event) => {
      if (!hasUserLocation) return true
      const d = haversineMiles(userLat, userLon, event.latitude, event.longitude)
      return d != null && d <= radiusMiles
    }

    // Sample events are only a fallback: show them only when this area has no real
    // events at all in the window. Swiped events still count as real, so swiping
    // through every real event doesn't bring the samples back.
    const realEventsInWindow = await all(
      `SELECT latitude, longitude FROM events
       WHERE starts_at BETWEEN ? AND ? AND id LIKE 'evt_%'`,
      [from, to],
    )
    const areaHasRealEvents = realEventsInWindow.some(isNearUser)
    // The samples move to their next showing once they've passed, so the fallback
    // still has events on a server that has been running for days.
    if (!areaHasRealEvents) await refreshSampleEvents()

    // Leave out events this user swiped on, and the other showings of those events
    // (same series within 3 days, so next week's run of a weekly event still shows).
    const events = await all(
      `SELECT e.*
       FROM events e
       WHERE e.starts_at BETWEEN ? AND ?
         AND (e.id LIKE 'evt_%' OR e.id LIKE 'seed-%')
         AND NOT EXISTS (
           SELECT 1 FROM user_interactions ui
           JOIN events x ON x.id = ui.event_id
           WHERE ui.session_id = ?
             AND ui.action IN ('like', 'dislike')
             AND (
               x.id = e.id
               OR (
                 e.series_key IS NOT NULL
                 AND x.series_key = e.series_key
                 AND ABS(julianday(x.starts_at) - julianday(e.starts_at)) < 3
               )
             )
         )`,
      [from, to, sessionId],
    )

    const prefs = await all(
      'SELECT category, weight FROM user_preferences WHERE session_id = ?',
      [sessionId],
    )
    const pickedCategories = new Set(prefs.map((p) => p.category))

    const tagRows = await all('SELECT tag, score FROM user_tag_scores WHERE session_id = ?', [
      sessionId,
    ])
    const userTagScores = new Map(tagRows.map((r) => [r.tag, r.score]))

    // Several saved showings of one event count as one like.
    const historical = await all(
      `SELECT e.category, ui.action, COUNT(DISTINCT COALESCE(e.series_key, e.id)) as count
       FROM user_interactions ui
       JOIN events e ON e.id = ui.event_id
       WHERE ui.session_id = ?
       GROUP BY e.category, ui.action`,
      [sessionId],
    )

    const scoreByCategory = new Map()
    for (const row of historical) {
      const current = scoreByCategory.get(row.category) ?? 0
      if (row.action === 'like') scoreByCategory.set(row.category, current + row.count * 2)
      // 'attended' is also written to user_event_attendance, which is scored below.
      // Counting it here too would double its weight.
      if (row.action === 'dislike') scoreByCategory.set(row.category, current - row.count * 2)
    }

    const attendance = await all(
      `SELECT e.category, a.status, COUNT(*) as count
       FROM user_event_attendance a
       JOIN events e ON e.id = a.event_id
       WHERE a.session_id = ?
       GROUP BY e.category, a.status`,
      [sessionId],
    )
    for (const row of attendance) {
      const current = scoreByCategory.get(row.category) ?? 0
      if (row.status === 'attended') scoreByCategory.set(row.category, current + row.count * 3)
      if (row.status === 'missed') scoreByCategory.set(row.category, current - row.count)
    }

    const nearby = events.filter((event) =>
      event.id.startsWith('seed-') ? !areaHasRealEvents : isNearUser(event),
    )

    const dayKey = new Date().toISOString().slice(0, 10)
    const enriched = nearby.map((event) => {
      let tagScreeningScore = 0
      for (const tag of tasteSignals(event.tags)) {
        tagScreeningScore += userTagScores.get(tag) ?? 0
      }

      // Onboarding picks are a head start, not a wall: a few swipes can outweigh them.
      const prefBonus = pickedCategories.has(event.category) ? PREFERENCE_BONUS : 0
      const behaviorScore = scoreByCategory.get(event.category) ?? 0

      const distanceMiles = haversineMiles(userLat, userLon, event.latitude, event.longitude)
      const preferenceScore = prefBonus + tagScreeningScore * 22 + behaviorScore * 18

      return {
        ...event,
        preferenceScore,
        tagScreeningScore,
        behaviorScore,
        distanceMiles,
        tieBreak: stableRandom(sessionId, event.id, dayKey),
      }
    })

    // Equal scores (everything, for a new user with no preference) go in a random
    // order that stays put for the day.
    enriched.sort((a, b) => b.preferenceScore - a.preferenceScore || a.tieBreak - b.tieBreak)

    res.json({
      events: mixInExploration(enriched).map(({ tieBreak, ...rest }) => rest),
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/events/:eventId/calendar.ics', async (req, res, next) => {
  try {
    const event = await get('SELECT * FROM events WHERE id = ?', [req.params.eventId])
    if (!event) {
      res.status(404).json({ message: 'Event not found' })
      return
    }
    const ics = buildEventIcs(event)
    if (!ics) {
      res.status(400).json({ message: 'Event is missing a start time' })
      return
    }
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8')
    res.setHeader('Content-Disposition', 'inline; filename="event.ics"')
    res.send(ics)
  } catch (error) {
    next(error)
  }
})

app.get('/api/events/:eventId', async (req, res, next) => {
  try {
    const event = await get('SELECT * FROM events WHERE id = ?', [req.params.eventId])
    if (!event) {
      res.status(404).json({ message: 'Event not found' })
      return
    }
    res.json({ event })
  } catch (error) {
    next(error)
  }
})

app.get('/api/my-events', async (req, res, next) => {
  try {
    const sessionId = await actingId(req, req.query.sessionId)
    const { from, to } = getMyEventsFetchWindow()
    // One query: saved events plus this user's attendance status (previously one extra
    // query per event).
    const events = await all(
      `SELECT e.*, a.status AS attendance_status
       FROM events e
       LEFT JOIN user_event_attendance a
         ON a.event_id = e.id AND a.session_id = ?
       WHERE e.id IN (
           SELECT event_id FROM user_interactions
           WHERE session_id = ? AND action IN ('like', 'attended')
         )
         AND (e.id LIKE 'evt_%' OR e.id LIKE 'seed-%')
         AND e.ends_at > ?
         AND e.starts_at <= ?
       ORDER BY e.starts_at ASC`,
      [sessionId, sessionId, from, to],
    )
    res.json({ events })
  } catch (error) {
    next(error)
  }
})

/** How far back the Past list on the Events tab reaches. */
const PAST_EVENTS_MS = 14 * 24 * 60 * 60 * 1000

/**
 * Saved events that have ended in the last 14 days, newest first, with this user's
 * attendance answer. Sample events are left out: they move to their next showing
 * once they pass, so there is nothing real to have attended.
 */
app.get('/api/my-events/past', async (req, res, next) => {
  try {
    const sessionId = await actingId(req, req.query.sessionId)
    const now = Date.now()
    const events = await all(
      `SELECT e.*, a.status AS attendance_status
       FROM events e
       LEFT JOIN user_event_attendance a
         ON a.event_id = e.id AND a.session_id = ?
       WHERE e.id IN (
           SELECT event_id FROM user_interactions
           WHERE session_id = ? AND action IN ('like', 'attended')
         )
         AND e.id LIKE 'evt_%'
         AND e.ends_at <= ?
         AND e.ends_at > ?
       ORDER BY e.starts_at DESC`,
      [sessionId, sessionId, new Date(now).toISOString(), new Date(now - PAST_EVENTS_MS).toISOString()],
    )
    res.json({ events })
  } catch (error) {
    next(error)
  }
})

app.use((error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    res.status(400).json({ message: 'Validation error', issues: error.issues })
    return
  }
  if (error instanceof HttpError) {
    res.status(error.status).json({ message: error.message })
    return
  }
  console.error(error)
  res.status(500).json({ message: 'Internal server error' })
})

initDb()
  .then(() => {
    app.listen(port, '0.0.0.0', () => {
      console.log(`Today API listening on ${port}`)
    })
  })
  .catch((error) => {
    console.error('Failed to initialize database', error)
    process.exit(1)
  })
