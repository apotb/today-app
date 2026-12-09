import { createHash } from 'node:crypto'

/** Every this-many cards, one comes from outside what the user has shown interest in. */
export const EXPLORE_EVERY = 4

/**
 * A number in [0, 1) that is the same for one user, event and day. Breaks ties in
 * the feed so a user with no signals yet sees events in a random order, without the
 * order reshuffling every time the deck is reranked after a swipe.
 */
export const stableRandom = (sessionId, eventId, dayKey) => {
  const hex = createHash('sha256').update(`${sessionId}|${eventId}|${dayKey}`).digest('hex')
  return parseInt(hex.slice(0, 8), 16) / 0x100000000
}

/**
 * Mixes events the user hasn't shown interest in (score of 0 or less) into the
 * ranked feed, one in every EXPLORE_EVERY cards, so their swipes can still teach the
 * ranking about other kinds of events. Both lists keep their own order, so the
 * least-disliked of the rest come first. When one list runs out, the other fills in.
 *
 * @template {{ preferenceScore: number }} T
 * @param {T[]} ranked sorted best first
 * @returns {T[]}
 */
export function mixInExploration(ranked) {
  const interested = ranked.filter((event) => event.preferenceScore > 0)
  const rest = ranked.filter((event) => event.preferenceScore <= 0)
  if (interested.length === 0 || rest.length === 0) return ranked
  const mixed = []
  let i = 0
  let j = 0
  while (i < interested.length || j < rest.length) {
    const exploreSlot = (mixed.length + 1) % EXPLORE_EVERY === 0
    if ((exploreSlot && j < rest.length) || i >= interested.length) mixed.push(rest[j++])
    else mixed.push(interested[i++])
  }
  return mixed
}
