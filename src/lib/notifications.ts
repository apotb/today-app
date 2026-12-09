import type { EventItem } from '../types/models'
import { formatTime12h } from './format'

const NOTIFIED_KEY = 'today.notified.events'
/** Set when the user picks "Not now" on the Events tab. Settings can still turn reminders on. */
const REMINDER_PROMPT_DISMISSED_KEY = 'today.reminders.promptDismissed'

/** Remind about saved events starting within this long. */
const REMIND_AHEAD_MS = 3 * 60 * 60 * 1000

export type ReminderPermission = NotificationPermission | 'unsupported'

/** The iOS app's web view has no Notification API, so reminders are web-only for now. */
export const getReminderPermission = (): ReminderPermission =>
  'Notification' in window ? Notification.permission : 'unsupported'

/** Fired after the permission or the "Not now" choice changes, so every tab can update. */
const REMINDERS_CHANGED_EVENT = 'today:reminders-changed'

export const onRemindersChanged = (handler: () => void) => {
  window.addEventListener(REMINDERS_CHANGED_EVENT, handler)
  return () => window.removeEventListener(REMINDERS_CHANGED_EVENT, handler)
}

const announceRemindersChanged = () => window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT))

/**
 * Asks the browser for permission. Call this only from a tap: Safari ignores requests
 * that don't come from one, and Chrome hides them.
 */
export async function enableReminders(): Promise<ReminderPermission> {
  if (!('Notification' in window)) return 'unsupported'
  const result = await Notification.requestPermission()
  announceRemindersChanged()
  return result
}

export const isReminderPromptDismissed = () => {
  try {
    return localStorage.getItem(REMINDER_PROMPT_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

export const dismissReminderPrompt = () => {
  try {
    localStorage.setItem(REMINDER_PROMPT_DISMISSED_KEY, '1')
  } catch {
    /* storage unavailable: the prompt just hides until the next load */
  }
  announceRemindersChanged()
}

const getNotified = () => {
  const raw = localStorage.getItem(NOTIFIED_KEY)
  if (!raw) return new Set<string>()
  try {
    return new Set<string>(JSON.parse(raw) as string[])
  } catch {
    return new Set<string>()
  }
}

const saveNotified = (ids: Set<string>) => {
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify(Array.from(ids)))
}

/** "in 45 min", "in 2 hr", "in 1 hr 30 min" */
const formatStartsIn = (ms: number) => {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 1) return 'starting now'
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `in ${hours} hr ${rest} min` : `in ${hours} hr`
}

/**
 * Shows one notification per saved event starting in the next 3 hours. Never asks for
 * permission; it does nothing until the user has turned reminders on.
 */
export function notifyUpcoming(events: EventItem[]) {
  if (getReminderPermission() !== 'granted') return

  const now = Date.now()
  const notified = getNotified()
  let changed = false

  for (const event of events) {
    const start = new Date(event.starts_at).getTime()
    if (start < now || start > now + REMIND_AHEAD_MS) continue
    if (notified.has(event.id)) continue
    new Notification(event.title, {
      body: `${formatTime12h(event.starts_at)} · ${formatStartsIn(start - now)}\n${event.location}`,
      icon: '/apple-touch-icon.png',
      // A second notification for the same event replaces the first instead of stacking.
      tag: event.id,
    })
    notified.add(event.id)
    changed = true
  }

  if (changed) saveNotified(notified)
}
