import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { CATEGORY_TAGS, tagsForCategory } from './categoryTags.js'
import { all, get, run } from './db.js'
import {
  categoryPlaceholderImage,
  normalizeTitleForDedup,
  seriesKey,
  venueKeyFromString,
} from './eventAggregation.js'
import { saveEvents } from './eventStore.js'
import { buildTasteTags } from './taste.js'

/**
 * Events pushed by the collector (the separate program that reads venue and city
 * websites). It sends only what changed since its last delivery; the format is in the
 * collector repo's CONTRACT.md ("Sending events to Today").
 *
 * - "changes": new and changed events, plus the ids of events that are gone. Accepted
 *   only when `sync.previousId` is the last delivery this server accepted for the area;
 *   otherwise the answer is 409 and the collector sends everything.
 * - "full": every event; the collector's other events for the area are deleted.
 *
 * Collector events are stored as `evt_` + the collector's id (`evt_col_...`): the feed
 * only shows `evt_` events, and these ids can never collide with Ticketmaster's. Events
 * without a time are stored but left out of the feed until it can show "Time not listed"
 * (see `/api/events/discover`). Like Ticketmaster's cleanup, nothing anyone swiped on or
 * marked attendance for is ever deleted.
 */

export const COLLECTOR_PATH = '/api/collector/events'
export const COLLECTOR_FORMAT = 'today-collector/events@1'
const MAX_EVENTS = 5000

/** Same rule as pruneEndedEvents: never delete what someone swiped on or attended. */
const NOT_INTERACTED = `id NOT IN (SELECT event_id FROM user_interactions)
  AND id NOT IN (SELECT event_id FROM user_event_attendance)`

/** True when the request's `Authorization: Bearer <key>` matches COLLECTOR_TOKEN. */
export function collectorKeyMatches(header, token) {
  const match = /^Bearer (.+)$/.exec(`${header ?? ''}`)
  if (!match || !token) return false
  const given = Buffer.from(match[1])
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

const isoTime = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), 'must be an ISO 8601 time')
const webLink = z
  .string()
  .max(2000)
  .refine((value) => /^https?:\/\//i.test(value), 'must be an http(s) link')
  .nullable()

const collectorEventSchema = z
  .object({
    id: z.string().regex(/^col_[0-9a-f]{16}$/),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(1000),
    startsAt: isoTime,
    endsAt: isoTime,
    timeKnown: z.boolean(),
    location: z.string().trim().min(1).max(300),
    address: z.string().max(300).nullable(),
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    category: z.enum(Object.keys(CATEGORY_TAGS)),
    cost: z.number().nonnegative().nullable(),
    imageUrl: webLink,
    sourceUrl: webLink,
  })
  .refine((e) => Date.parse(e.endsAt) >= Date.parse(e.startsAt), 'endsAt is before startsAt')

const timeZoneSchema = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}, 'unknown time zone')

export const collectorDeliverySchema = z
  .object({
    format: z.literal(COLLECTOR_FORMAT),
    area: z.object({
      id: z.string().trim().min(1).max(100),
      name: z.string().nullable().optional(),
      timeZone: timeZoneSchema,
    }),
    sync: z.object({
      mode: z.enum(['changes', 'full']),
      id: z.number().int().positive(),
      previousId: z.number().int().positive().nullable(),
    }),
    events: z.array(collectorEventSchema).max(MAX_EVENTS),
    removed: z.array(z.string().regex(/^col_[0-9a-f]{16}$/)).max(MAX_EVENTS),
  })
  .refine((d) => d.sync.mode === 'changes' || d.removed.length === 0, 'a full delivery has no removed list')

/** "HH:MM:SS" in the area's time zone, for the time-of-day taste tag. */
const localTimeOf = (iso, timeZone) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso))

/** A collector event in the shape saveEvents stores. */
export function toStoredEvent(event, area) {
  const id = `evt_${event.id}`
  const series = seriesKey(
    normalizeTitleForDedup(event.title),
    venueKeyFromString(event.location, event.address ?? ''),
    null,
  )
  return {
    id,
    // The collector's title as it is: its checks depend on the exact words.
    title: event.title,
    description: event.description || `${event.title} at ${event.location}.`,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    cost: event.cost,
    imageUrl: event.imageUrl ?? categoryPlaceholderImage(event.category, series),
    category: event.category,
    location: event.location,
    address: event.address,
    latitude: event.latitude,
    longitude: event.longitude,
    tags: Array.from(
      new Set([
        ...tagsForCategory(event.category),
        // No time-of-day tag for an event without a time.
        ...buildTasteTags({
          localTime: event.timeKnown ? localTimeOf(event.startsAt, area.timeZone) : null,
          cost: event.cost,
        }),
      ]),
    ),
    sourceUrl: event.sourceUrl,
    seriesKey: series,
    ageMin: null,
    provider: 'collector',
    timeKnown: event.timeKnown,
    collectorArea: area.id,
  }
}

/** Deliveries one at a time, so two can't interleave their reads and writes. */
let queue = Promise.resolve()

/**
 * Applies one delivery (already checked by collectorDeliverySchema). Returns
 * { status, body } for the response.
 */
export function applyCollectorDelivery(delivery) {
  const next = queue.then(() => applyNow(delivery))
  queue = next.catch(() => {})
  return next
}

async function applyNow({ area, sync, events, removed }) {
  const last = await get('SELECT sync_id FROM collector_syncs WHERE area = ?', [area.id])
  if (sync.mode === 'changes' && (last?.sync_id ?? null) !== sync.previousId) {
    return {
      status: 409,
      body: { needFull: true, lastSyncId: last?.sync_id ?? null, message: 'send the full list' },
    }
  }

  const stored = events.map((event) => toStoredEvent(event, area))
  let deleted = 0
  await run('BEGIN')
  try {
    await saveEvents(stored)
    if (sync.mode === 'full') {
      // Everything the collector has for this area is in the list: the rest is gone.
      const keep = new Set(stored.map((e) => e.id))
      const current = await all(
        `SELECT id FROM events WHERE provider = 'collector' AND collector_area = ? AND ${NOT_INTERACTED}`,
        [area.id],
      )
      for (const { id } of current) {
        if (!keep.has(id)) deleted += (await run('DELETE FROM events WHERE id = ?', [id])).changes
      }
    } else {
      for (const id of removed) {
        deleted += (
          await run(
            `DELETE FROM events
             WHERE id = ? AND provider = 'collector' AND collector_area = ? AND ${NOT_INTERACTED}`,
            [`evt_${id}`, area.id],
          )
        ).changes
      }
    }
    // Collector events that have ended (Ticketmaster's are pruned when an area syncs).
    await run(
      `DELETE FROM events WHERE provider = 'collector' AND ends_at < ? AND ${NOT_INTERACTED}`,
      [new Date().toISOString()],
    )
    await run(
      `INSERT INTO collector_syncs (area, sync_id, received_at) VALUES (?, ?, ?)
       ON CONFLICT(area) DO UPDATE SET sync_id = excluded.sync_id, received_at = excluded.received_at`,
      [area.id, sync.id, new Date().toISOString()],
    )
    await run('COMMIT')
  } catch (error) {
    await run('ROLLBACK')
    throw error
  }

  return {
    status: 200,
    body: {
      ok: true,
      syncId: sync.id,
      saved: stored.length,
      removed: deleted,
      skippedWithoutTime: stored.filter((e) => !e.timeKnown).length,
    },
  }
}
