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

/** "Today", "Tomorrow", "Yesterday", else "Fri, Dec 11". */
export const formatEventDay = (iso: string, nowMs = Date.now()) => {
  const start = new Date(iso).getTime()
  // Rounded, so a daylight-saving day (23 or 25 hours) still counts as one day.
  const days = Math.round((localMidnight(start) - localMidnight(nowMs)) / DAY_MS)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  return new Date(start).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
}

/** "Today · 7:30 PM", "Tomorrow · 7:30 PM", "Yesterday · 7:30 PM", else "Fri, Dec 11 · 7:30 PM". */
export const formatEventWhen = (iso: string, nowMs = Date.now()) =>
  `${formatEventDay(iso, nowMs)} · ${formatTime12h(iso)}`

/**
 * When line for an event with several showings: the range of days, then the time
 * if every showing starts at the same time of day, else "Varying times".
 * "Today – Tomorrow · 7:30 PM", "Tue, Dec 8 – Thu, Dec 10 · Varying times".
 * One showing reads the same as formatEventWhen.
 */
export const formatShowingsWhen = (startIsos: string[], nowMs = Date.now()) => {
  if (startIsos.length === 0) return ''
  const sorted = [...startIsos].sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
  const first = formatEventDay(sorted[0], nowMs)
  const last = formatEventDay(sorted[sorted.length - 1], nowMs)
  const days = first === last ? first : `${first} – ${last}`
  const times = new Set(sorted.map(formatTime12h))
  return `${days} · ${times.size === 1 ? formatTime12h(sorted[0]) : 'Varying times'}`
}

/** The when line for a card: one showing or several. */
export const formatCardWhen = (event: { starts_at: string; showings?: { starts_at: string }[] }) =>
  event.showings && event.showings.length > 1
    ? formatShowingsWhen(event.showings.map((showing) => showing.starts_at))
    : formatEventWhen(event.starts_at)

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
