export const formatTime12h = (iso: string) =>
  new Date(iso).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })

/**
 * Price label for an event. `null` means the source didn't list a price, so it
 * must not be shown as "Free"; only an explicit 0 is free.
 */
export const formatPrice = (cost: number | null | undefined) => {
  if (cost == null || !Number.isFinite(cost)) return 'Price not listed'
  if (cost <= 0) return 'Free'
  return Number.isInteger(cost) ? `$${cost}` : `$${cost.toFixed(2)}`
}

const DAY_MS = 24 * 60 * 60 * 1000

const localMidnight = (ms: number) => {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** "Today · 7:30 PM", "Tomorrow · 7:30 PM", "Yesterday · 7:30 PM", else "Fri, Dec 11 · 7:30 PM". */
export const formatEventWhen = (iso: string, nowMs = Date.now()) => {
  const start = new Date(iso).getTime()
  // Rounded, so a daylight-saving day (23 or 25 hours) still counts as one day.
  const days = Math.round((localMidnight(start) - localMidnight(nowMs)) / DAY_MS)
  const day =
    days === 0
      ? 'Today'
      : days === 1
        ? 'Tomorrow'
        : days === -1
          ? 'Yesterday'
          : new Date(start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
  return `${day} · ${formatTime12h(iso)}`
}

/** "Skully's Music Diner · $26". An unlisted price is left off rather than spelled out. */
export const formatVenueAndPrice = (location: string, cost: number | null | undefined) =>
  cost == null || !Number.isFinite(cost) ? location : `${location} · ${formatPrice(cost)}`

export const formatDateTime12h = (iso: string) =>
  new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
