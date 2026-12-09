import { randomUUID } from 'node:crypto'
import { aggregateAndDedupeEvents } from './eventAggregation.js'
import {
  pickBestTicketmasterImage,
  professionalizeDescription,
  professionalizeTitle,
  ticketmasterCostFromApi,
} from './eventPresentation.js'
import { detectAgeMin } from './ageRestriction.js'
import { buildTasteTags } from './taste.js'

const FEED_RANGE_MS = 48 * 60 * 60 * 1000

/**
 * The UTC time for a wall-clock date and time at a place, e.g. 2026-12-07 19:30:00 in
 * America/New_York. Returns null if the zone is missing or unknown.
 */
export const zonedTimeToIso = (localDate, localTime, timeZone) => {
  if (!timeZone) return null
  const asUtc = new Date(`${localDate}T${localTime}Z`)
  if (Number.isNaN(asUtc.getTime())) return null
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(asUtc)
    const part = (type) => Number(parts.find((p) => p.type === type)?.value)
    const wallClockInZone = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
      part('second'),
    )
    // How far the zone is from UTC at that moment; shift back by it.
    const offsetMs = wallClockInZone - asUtc.getTime()
    return new Date(asUtc.getTime() - offsetMs).toISOString()
  } catch {
    return null
  }
}

const ticketmasterStartIso = (event) => {
  const d = event?.dates?.start
  if (!d) return null
  if (d.dateTime) {
    const parsed = new Date(d.dateTime)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  if (d.localDate) {
    const lt = d.localTime ? String(d.localTime) : ''
    let timePart = '12:00:00'
    if (lt.length >= 8) timePart = lt.slice(0, 8)
    else if (lt.length === 5) timePart = `${lt}:00`
    // Events with no exact time only have the venue's local date (and maybe time).
    // Read it in the venue's time zone; the server's own zone (UTC on Render) would
    // put an Ohio event 4-5 hours off.
    const timeZone = event?.dates?.timezone ?? event?._embedded?.venues?.[0]?.timezone
    const zoned = zonedTimeToIso(d.localDate, timePart, timeZone)
    if (zoned) return zoned
    const combined = `${d.localDate}T${timePart}`
    const parsed = new Date(combined)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
    const fallback = new Date(`${d.localDate}T12:00:00.000Z`)
    if (!Number.isNaN(fallback.getTime())) return fallback.toISOString()
  }
  return null
}

const mapCategory = (raw = '') => {
  const value = raw.toLowerCase()
  if (value.includes('music')) return 'music-nightlife'
  if (value.includes('sport')) return 'sports-fitness'
  if (value.includes('art') || value.includes('museum') || value.includes('theatre')) return 'arts-culture'
  if (value.includes('food')) return 'food-drink'
  if (value.includes('comedy')) return 'comedy-improv'
  if (value.includes('festival') || value.includes('fair')) return 'festivals-fairs'
  if (value.includes('family')) return 'family-friendly'
  if (value.includes('film') || value.includes('media')) return 'film-media'
  if (value.includes('tech')) return 'tech-ai'
  return 'social-meetups'
}

/**
 * Ticketmaster keeps cancelled and postponed events in search results, with a status.
 * ("canceled" is Ticketmaster's spelling; accept both.) Rescheduled events carry their
 * new date, so they stay.
 */
const NOT_HAPPENING = new Set(['canceled', 'cancelled', 'postponed'])
export const isTicketmasterEventOff = (event) =>
  NOT_HAPPENING.has(String(event?.dates?.status?.code ?? '').toLowerCase())

export const normalizeTicketmasterEvent = (event) => {
  if (isTicketmasterEventOff(event)) return null
  const start = ticketmasterStartIso(event)
  if (!start) return null
  const venue = event?._embedded?.venues?.[0]
  const classification = event?.classifications?.[0]
  const categoryRaw = classification?.segment?.name ?? classification?.genre?.name ?? ''
  const image = pickBestTicketmasterImage(event?.images)
  const venueAddress = [venue?.address?.line1, venue?.city?.name, venue?.state?.stateCode]
    .filter(Boolean)
    .join(', ')
  const promoter = event?.promoter?._embedded?.promoters?.[0] ?? event?.promoter
  const organizerKey = promoter?.id ?? promoter?.name ?? null
  const lat = venue?.location?.latitude != null ? Number(venue.location.latitude) : null
  const lng = venue?.location?.longitude != null ? Number(venue.location.longitude) : null

  const info = [event?.info, event?.pleaseNote].filter(Boolean).join(' ').trim()
  // Missing Ticketmaster prices stay null so the UI does not show them as free.
  const cost = ticketmasterCostFromApi(event)
  // Detect on the raw title and notes. Title cleanup later strips "+" characters.
  const ageMin = detectAgeMin({
    title: event?.name ?? '',
    notes: info,
    legalAgeEnforced: event?.ageRestrictions?.legalAgeEnforced,
  })

  return {
    id: `tm_${event.id ?? randomUUID()}`,
    title: professionalizeTitle(event.name ?? 'Local Event'),
    description: professionalizeDescription(info),
    startsAt: start,
    endsAt: new Date(new Date(start).getTime() + 2 * 60 * 60 * 1000).toISOString(),
    cost,
    imageUrl: image ?? null,
    category: mapCategory(categoryRaw),
    ageMin,
    location: venue?.name ?? 'Local Venue',
    address: venueAddress || venue?.name || 'Local Venue',
    sourceUrl: event?.url ?? null,
    latitude: Number.isFinite(lat) ? lat : null,
    longitude: Number.isFinite(lng) ? lng : null,
    provider: 'ticketmaster',
    organizerKey: organizerKey ? String(organizerKey) : null,
    tags: buildTasteTags({
      genre: classification?.genre?.name,
      subgenre: classification?.subGenre?.name,
      localTime: event?.dates?.start?.localTime,
      cost,
    }),
  }
}

const normalizeText = (value = '') => value.toLowerCase().replace(/\s+/g, ' ').trim()

const uniqEvents = (events) => {
  const seenIds = new Set()
  const seenUrls = new Set()
  const out = []
  for (const event of events) {
    if (!event?.id) continue
    const eventUrl = normalizeText(event?.sourceUrl ?? '')
    if (seenIds.has(event.id)) continue
    if (eventUrl && seenUrls.has(eventUrl)) continue
    seenIds.add(event.id)
    if (eventUrl) seenUrls.add(eventUrl)
    out.push(event)
  }
  return out
}

/**
 * Returns { events, complete }. `complete` is true only when Ticketmaster answered and
 * every matching event fit in this one page, so an event missing from `events` really
 * is no longer listed (cancelled, moved, or an "if necessary" game that wasn't needed).
 */
const fetchTicketmasterEvents = async (location = {}, radius = 25, unit = 'miles') => {
  const key = process.env.TICKETMASTER_API_KEY
  if (!key) {
    return { events: [], complete: false }
  }

  const hasCoords =
    location.latitude != null &&
    location.longitude != null &&
    Number.isFinite(Number(location.latitude)) &&
    Number.isFinite(Number(location.longitude))
  if (!hasCoords) return { events: [], complete: false }

  const now = new Date()
  const end = new Date(Date.now() + FEED_RANGE_MS)
  const params = new URLSearchParams({
    apikey: key,
    size: '200',
    sort: 'date,asc',
    startDateTime: now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    endDateTime: end.toISOString().replace(/\.\d{3}Z$/, 'Z'),
  })

  params.set('latlong', `${location.latitude},${location.longitude}`)
  // Ask for at least 1 so a radius of 0 is a valid search; discover filters exactly.
  params.set('radius', `${Math.max(1, Math.ceil(radius))}`)
  params.set('unit', unit === 'km' ? 'km' : 'miles')

  try {
    const response = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events.json?${params.toString()}`,
    )
    if (!response.ok) {
      return { events: [], complete: false }
    }
    const body = await response.json()
    const raw = body?._embedded?.events ?? []
    const total = Number(body?.page?.totalElements)
    const events = raw.map(normalizeTicketmasterEvent).filter(Boolean)
    return { events, complete: Number.isFinite(total) && total <= raw.length }
  } catch {
    return { events: [], complete: false }
  }
}

/**
 * Returns { events, ticketmasterComplete }. See fetchTicketmasterEvents for what
 * "complete" means; the sync only removes vanished events after a complete answer.
 */
export const fetchExternalEvents = async (options = {}) => {
  const { radius = 25, unit = 'miles' } = options
  const { location = {} } = options

  const hasCoords =
    location.latitude != null &&
    location.longitude != null &&
    Number.isFinite(Number(location.latitude)) &&
    Number.isFinite(Number(location.longitude))
  if (!hasCoords) {
    return { events: [], ticketmasterComplete: false }
  }

  // Ticketmaster is currently the only source. Add new providers here; results are
  // merged and deduplicated across sources by aggregateAndDedupeEvents.
  const ticketmaster = await fetchTicketmasterEvents(location, radius, unit)

  const merged = uniqEvents([...ticketmaster.events])
  return {
    events: merged.length ? aggregateAndDedupeEvents(merged) : [],
    ticketmasterComplete: ticketmaster.complete,
  }
}
