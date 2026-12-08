import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import type { EventItem } from '../types/models'
import { formatEventDay, formatTime12h } from '../lib/format'

type Props = {
  event: EventItem
  /** Every showing of the event, soonest first. */
  showings: EventItem[]
  /** The ids picked, or null when the user backs out. */
  onDone: (eventIds: string[] | null) => void
}

/** Asks which showings of a liked event to save. One row per day, a chip per time. */
export function ShowtimePicker({ event, showings, onDone }: Props) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const firstChipRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    firstChipRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDone(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onDone])

  const days: { label: string; showings: EventItem[] }[] = []
  for (const showing of showings) {
    const label = formatEventDay(showing.starts_at)
    const day = days.find((d) => d.label === label)
    if (day) day.showings.push(showing)
    else days.push({ label, showings: [showing] })
  }

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const count = picked.size
  const saveLabel = count === 0 ? 'Pick a time' : count === 1 ? 'Save' : `Save ${count} showings`

  return createPortal(
    <motion.div
      className="modal-backdrop showtime-backdrop"
      onClick={() => onDone(null)}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15 }}
    >
      <motion.div
        className="showtime-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="showtime-title"
        aria-describedby="showtime-event"
        onClick={(e) => e.stopPropagation()}
        initial={{ y: 40, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 420, damping: 34 }}
      >
        <h2 id="showtime-title">When are you going?</h2>
        <p id="showtime-event" className="showtime-event">
          {event.title}
        </p>
        <div className="showtime-days">
          {days.map((day, dayIndex) => (
            <div key={day.label} className="showtime-day">
              <span className="showtime-day-label">{day.label}</span>
              <div className="showtime-times">
                {day.showings.map((showing, i) => {
                  const on = picked.has(showing.id)
                  return (
                    <button
                      key={showing.id}
                      ref={dayIndex === 0 && i === 0 ? firstChipRef : undefined}
                      type="button"
                      className={on ? 'showtime-chip active' : 'showtime-chip'}
                      aria-pressed={on}
                      aria-label={`${day.label}, ${formatTime12h(showing.starts_at)}`}
                      onClick={() => toggle(showing.id)}
                    >
                      {formatTime12h(showing.starts_at)}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
        <div className="showtime-actions">
          <button type="button" className="btn btn-ghost" onClick={() => onDone(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={count === 0}
            onClick={() => onDone(showings.filter((s) => picked.has(s.id)).map((s) => s.id))}
          >
            {saveLabel}
          </button>
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  )
}
