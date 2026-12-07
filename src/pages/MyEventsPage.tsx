import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import { EventCalendar } from '../components/EventCalendar'
import { EventExpandPage, type ExpandOrigin } from '../components/EventExpandPage'
import { CALENDAR_WINDOW_MS, eventEndMs } from '../lib/calendarLayout'
import { formatDateTime12h } from '../lib/format'
import { getSessionId } from '../lib/session'
import type { EventItem } from '../types/models'
import {
  dismissReminderPrompt,
  enableReminders,
  getReminderPermission,
  isReminderPromptDismissed,
  notifyUpcoming,
  onRemindersChanged,
} from '../lib/notifications'

type Attendance = 'attended' | 'missed'

export function MyEventsPage({ active }: { active: boolean }) {
  const [events, setEvents] = useState<EventItem[]>([])
  const [selected, setSelected] = useState<{ event: EventItem; origin: ExpandOrigin } | null>(null)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  /** The most recently removed event, so it can be put back. */
  const [lastRemoved, setLastRemoved] = useState<EventItem | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [loading, setLoading] = useState(true)
  const [ready, setReady] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const readyRef = useRef(false)
  const [view, setView] = useState<'upcoming' | 'past'>('upcoming')
  /** Saved events that already ended, newest first. Null until the first load. */
  const [past, setPast] = useState<EventItem[] | null>(null)
  const [pastError, setPastError] = useState('')
  const [reminderPermission, setReminderPermission] = useState(getReminderPermission)
  const [reminderPromptDismissed, setReminderPromptDismissed] = useState(isReminderPromptDismissed)
  const [reminderNote, setReminderNote] = useState('')

  const refreshPast = useCallback(async () => {
    try {
      const response = await api.getPastEvents(getSessionId())
      setPast(response.events)
      setPastError('')
    } catch (e) {
      setPastError(e instanceof Error ? e.message : 'Failed to load past events.')
    }
  }, [])

  const refreshEvents = useCallback(async (silent = false) => {
    const quiet = silent && readyRef.current
    if (!quiet) {
      setLoading(true)
      setError('')
    }
    // Past events load on their own, so a problem there never hides the calendar.
    void refreshPast()
    try {
      // Saved events are kept on the server, so no provider sync (or location) is needed here.
      const response = await api.getMyEvents(getSessionId())
      setEvents(response.events)
      setNowMs(Date.now())
      readyRef.current = true
      setReady(true)
      setError('')
    } catch (e) {
      if (!readyRef.current) {
        setError(e instanceof Error ? e.message : 'Failed to load your events.')
      }
    } finally {
      if (!quiet) setLoading(false)
    }
  }, [refreshPast])

  useEffect(() => {
    const id = window.setTimeout(() => {
      void refreshEvents(false)
    }, 0)
    return () => window.clearTimeout(id)
  }, [refreshEvents])

  const wasActive = useRef(false)
  useEffect(() => {
    const becameActive = active && !wasActive.current
    wasActive.current = active
    if (!becameActive || !readyRef.current) return
    void refreshEvents(true)
  }, [active, refreshEvents])

  useEffect(() => {
    if (active) return
    setSelected(null)
  }, [active])

  // Keep the current-time line and the 48-hour window moving.
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(id)
  }, [])

  // Checked every minute while Today is open, so a reminder can arrive without a reload.
  // Does nothing until the user turns reminders on.
  useEffect(() => {
    notifyUpcoming(events)
  }, [events, nowMs, reminderPermission])

  useEffect(
    () =>
      onRemindersChanged(() => {
        setReminderPermission(getReminderPermission())
        setReminderPromptDismissed((prev) => prev || isReminderPromptDismissed())
      }),
    [],
  )

  const upcoming = useMemo(
    () =>
      // Keep events that are happening right now (started but not ended), not just
      // ones that haven't started, so their details and directions stay one tap away.
      events.filter((event) => {
        const start = new Date(event.starts_at).getTime()
        return eventEndMs(event) > nowMs && start <= nowMs + CALENDAR_WINDOW_MS
      }),
    [events, nowMs],
  )

  const unanswered = past?.filter((event) => !event.attendance_status).length ?? 0

  const restore = (event: EventItem) =>
    setEvents((prev) => (prev.some((e) => e.id === event.id) ? prev : [...prev, event]))

  const removeEvent = async (event: EventItem) => {
    setActionError('')
    setLastRemoved(null)
    setEvents((prev) => prev.filter((e) => e.id !== event.id))
    try {
      await api.undoInteraction(getSessionId(), event.id, 'like')
      setLastRemoved(event)
    } catch {
      restore(event)
      setActionError(`Couldn't remove "${event.title}". Check your connection and try again.`)
    }
  }

  const undoRemove = async () => {
    if (!lastRemoved || undoing) return
    const event = lastRemoved
    setUndoing(true)
    setActionError('')
    try {
      await api.submitInteraction(getSessionId(), event.id, 'like')
      restore(event)
      setLastRemoved((prev) => (prev?.id === event.id ? null : prev))
    } catch {
      setActionError(`Couldn't restore "${event.title}". Check your connection and try again.`)
    } finally {
      setUndoing(false)
    }
  }

  const setStatus = (eventId: string, status: Attendance | null) =>
    setPast((prev) =>
      prev ? prev.map((e) => (e.id === eventId ? { ...e, attendance_status: status } : e)) : prev,
    )

  const answerAttendance = async (event: EventItem, status: Attendance) => {
    if (event.attendance_status === status) return
    const previous = event.attendance_status ?? null
    setActionError('')
    setStatus(event.id, status)
    try {
      await api.setAttendance(getSessionId(), event.id, status)
    } catch {
      setStatus(event.id, previous)
      setActionError(`Couldn't save your answer for "${event.title}". Check your connection and try again.`)
    }
  }

  const turnOnReminders = async () => {
    const result = await enableReminders()
    setReminderPermission(result)
    if (result === 'granted') {
      setReminderNote(
        "Reminders are on. You'll get one up to 3 hours before a saved event starts, while Today is open.",
      )
    } else if (result === 'denied') {
      setReminderNote('Notifications are blocked. You can allow them for this site in your browser settings.')
    }
  }

  const hideReminderPrompt = () => {
    setReminderPromptDismissed(true)
    dismissReminderPrompt()
  }

  const showReminderPrompt =
    view === 'upcoming' &&
    reminderPermission === 'default' &&
    !reminderPromptDismissed &&
    upcoming.length > 0

  if (loading && !ready) {
    return (
      <div className="page page-events-loading">
        <h1>Events</h1>
        <div className="events-loading events-loading-full" role="status">
          <div className="spinner spinner-lg" aria-hidden />
          <p className="events-loading-title">Loading your events…</p>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <div className="events-header">
        <h1>Events</h1>
        <div className="events-view-toggle" role="group" aria-label="Show events">
          <button
            type="button"
            className={view === 'upcoming' ? 'is-active' : undefined}
            aria-pressed={view === 'upcoming'}
            onClick={() => setView('upcoming')}
          >
            Upcoming
          </button>
          <button
            type="button"
            className={view === 'past' ? 'is-active' : undefined}
            aria-pressed={view === 'past'}
            onClick={() => setView('past')}
          >
            Past
            {unanswered > 0 ? (
              <span className="events-view-count" aria-label={`${unanswered} to answer`}>
                {unanswered}
              </span>
            ) : null}
          </button>
        </div>
      </div>
      {actionError ? (
        <p className="error" role="alert">
          {actionError}
        </p>
      ) : null}
      {reminderNote ? (
        <p className="status reminder-note" role="status">
          {reminderNote}
        </p>
      ) : null}
      {view === 'upcoming' ? (
        <>
          {error ? <p className="error">{error}</p> : null}
          {showReminderPrompt ? (
            <section className="reminder-prompt" aria-label="Event reminders">
              <p>Want a heads-up before your saved events start?</p>
              <div className="reminder-prompt-actions">
                <button type="button" className="btn btn-primary" onClick={() => void turnOnReminders()}>
                  Remind me
                </button>
                <button type="button" className="btn btn-ghost" onClick={hideReminderPrompt}>
                  Not now
                </button>
              </div>
            </section>
          ) : null}
          {!error && upcoming.length === 0 ? (
            <p className="empty events-calendar-subtitle">
              No saved events in the next 48 hours. Swipe right on events you want to attend.
            </p>
          ) : null}
          {!error && upcoming.length > 0 ? (
            <EventCalendar
              events={upcoming}
              nowMs={nowMs}
              onSelect={(event, block) => {
                const rect = block.getBoundingClientRect()
                setSelected({
                  event,
                  origin: {
                    top: rect.top,
                    left: rect.left,
                    width: rect.width,
                    height: rect.height,
                    radius: 6,
                    imageHeight: Math.max(rect.height, 1),
                    fadeContent: true,
                  },
                })
              }}
              onRemove={(event) => void removeEvent(event)}
            />
          ) : null}
        </>
      ) : (
        <PastEvents events={past} error={pastError} onAnswer={(event, status) => void answerAttendance(event, status)} />
      )}
      {lastRemoved && view === 'upcoming' ? (
        <div className="cal-undo" role="status">
          <span>Removed {lastRemoved.title}</span>
          <button type="button" onClick={() => void undoRemove()} disabled={undoing}>
            Undo
          </button>
        </div>
      ) : null}
      {active && selected ? (
        <EventExpandPage
          event={selected.event}
          origin={selected.origin}
          measureOrigin={() => {
            const el = document.querySelector(`[data-event-id="${CSS.escape(selected.event.id)}"]`)
            if (!(el instanceof HTMLElement)) return null
            const rect = el.getBoundingClientRect()
            return {
              top: rect.top,
              left: rect.left,
              width: rect.width,
              height: rect.height,
              radius: 6,
              imageHeight: Math.max(rect.height, 1),
              fadeContent: true,
            }
          }}
          onExited={() => setSelected(null)}
        />
      ) : null}
    </div>
  )
}

function PastEvents({
  events,
  error,
  onAnswer,
}: {
  events: EventItem[] | null
  error: string
  onAnswer: (event: EventItem, status: Attendance) => void
}) {
  if (error && !events) return <p className="error">{error}</p>
  if (!events) {
    return (
      <p className="status" role="status">
        Loading past events…
      </p>
    )
  }
  if (events.length === 0) {
    return <p className="empty">Events you saved will show up here after they end, so you can say whether you went.</p>
  }
  return (
    <section className="past-events" aria-label="Past saved events">
      <p className="status past-events-intro">Did you go? Your answers help Today learn what you like.</p>
      <ul>
        {events.map((event) => (
          <li key={event.id}>
            <div className="past-info">
              <p className="past-title">{event.title}</p>
              <p className="status past-meta">
                {formatDateTime12h(event.starts_at)} · {event.location}
              </p>
            </div>
            <div className="attendance-actions" role="group" aria-label={`Did you go to ${event.title}?`}>
              <button
                type="button"
                className={`btn btn-ghost ${event.attendance_status === 'attended' ? 'active' : ''}`}
                aria-pressed={event.attendance_status === 'attended'}
                onClick={() => onAnswer(event, 'attended')}
              >
                I went
              </button>
              <button
                type="button"
                className={`btn btn-ghost ${event.attendance_status === 'missed' ? 'active' : ''}`}
                aria-pressed={event.attendance_status === 'missed'}
                onClick={() => onAnswer(event, 'missed')}
              >
                Didn&apos;t go
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
