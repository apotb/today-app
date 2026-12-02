import { haversineMiles } from './geo.js'

/**
 * Which saved Ticketmaster events have disappeared from Ticketmaster: they are in the
 * area and time window that was just searched, but the (complete) answer no longer
 * lists them. That's how cancelled events and "if necessary" games that weren't needed
 * leave the feed.
 *
 * Only events well inside the searched circle count (90% of the radius), so a small
 * difference in how distance is measured never removes an event at the edge.
 *
 * @param saved       [{ id, latitude, longitude }] saved Ticketmaster events in the window
 * @param stillListed ids in the answer that was just saved
 * @param area        { latitude, longitude, radiusMiles } of the search
 */
export function findVanishedEventIds(saved, stillListed, area) {
  const listed = new Set(stillListed)
  const limit = area.radiusMiles * 0.9
  return saved
    .filter((event) => !listed.has(event.id))
    .filter((event) => {
      const d = haversineMiles(area.latitude, area.longitude, event.latitude, event.longitude)
      return d != null && d <= limit
    })
    .map((event) => event.id)
}
