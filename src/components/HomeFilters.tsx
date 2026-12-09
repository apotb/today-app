import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion } from 'framer-motion'
import { INTERESTS, type InterestId } from '../lib/interests'
import { VIBES, type VibeId } from '../lib/vibes'

type Props = {
  vibes: VibeId[]
  onVibesChange: (next: VibeId[]) => void
  filter: InterestId[]
  onFilterChange: (next: InterestId[]) => void
  /** While the swipe tutorial plays: a tap would change the card and restart the tutorial. */
  locked?: boolean
}

/**
 * The row above the Home deck: a Filter button (kinds of events, chosen in a pop-up)
 * and the vibe chips, which drift slowly across the row. Tap a chip to turn it on or
 * off, or scroll the row by hand to find one.
 */
export function HomeFilters({ vibes, onVibesChange, filter, onFilterChange, locked = false }: Props) {
  const [filterOpen, setFilterOpen] = useState(false)

  return (
    <div className={locked ? 'home-filters is-locked' : 'home-filters'} inert={locked}>
      <button
        type="button"
        className={filter.length ? 'home-filter-btn active' : 'home-filter-btn'}
        onClick={() => setFilterOpen(true)}
        aria-label={filter.length ? `Filter, ${filter.length} on` : 'Filter'}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 4h12M4.5 8h7M7 12h2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        Filter
        {filter.length ? <span className="home-filter-count">{filter.length}</span> : null}
      </button>
      <VibeRow selected={vibes} onChange={onVibesChange} />
      {filterOpen ? (
        <ChipDialog
          title="Filter"
          subtitle="Only show these kinds of events."
          options={INTERESTS}
          selected={filter}
          onChange={onFilterChange}
          onClose={() => setFilterOpen(false)}
        />
      ) : null}
    </div>
  )
}

/** Drift speed of the vibe row, in px per second. */
const DRIFT_SPEED = 22
/** After the user scrolls or touches the row, it waits this long before drifting again. */
const RESUME_AFTER_MS = 2500
/** Copies of the chips: enough that the row loops without a gap on wide screens. */
const COPIES = 4

/**
 * The vibe chips, drifting right to left in a loop. The row is a normal scroller,
 * so a finger, trackpad, or wheel can take over; a mouse can also drag it. The
 * scroll position stays inside the second copy, which keeps the loop seamless.
 */
function VibeRow({ selected, onChange }: { selected: VibeId[]; onChange: (next: VibeId[]) => void }) {
  const rowRef = useRef<HTMLDivElement>(null)
  const firstSetRef = useRef<HTMLSpanElement>(null)
  const drag = useRef<{ startX: number; startScroll: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)
  const pauseRef = useRef<() => void>(() => {})
  const shiftDragRef = useRef<(by: number) => void>(() => {})

  useEffect(() => {
    const row = rowRef.current
    const firstSet = firstSetRef.current
    if (!row || !firstSet) return
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const canHover = window.matchMedia('(hover: hover) and (pointer: fine)').matches
    let setWidth = firstSet.offsetWidth
    let pos = setWidth
    let expected = 0
    let pausedUntil = 0
    let hovering = false
    let last = performance.now()
    let frame = 0

    // Keep the position in the second copy; jumping by one copy's width looks identical.
    const wrap = () => {
      if (setWidth <= 0) return 0
      const before = pos
      while (pos < setWidth) pos += setWidth
      while (pos >= setWidth * 2) pos -= setWidth
      return pos - before
    }
    const place = () => {
      row.scrollLeft = pos
      expected = row.scrollLeft
    }
    const pause = () => {
      pausedUntil = performance.now() + RESUME_AFTER_MS
    }
    pauseRef.current = pause
    shiftDragRef.current = (by: number) => {
      if (drag.current) drag.current.startScroll += by
    }

    place()
    const tick = (now: number) => {
      const dt = Math.min(now - last, 100)
      last = now
      if (!reduceMotion && !hovering && !drag.current && now >= pausedUntil) {
        pos += (DRIFT_SPEED * dt) / 1000
        wrap()
        place()
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    // A scroll the drift didn't make is the user's: follow it, and pause the drift.
    const onScroll = () => {
      if (Math.abs(row.scrollLeft - expected) <= 1.5) return
      pause()
      pos = row.scrollLeft
      const shifted = wrap()
      if (shifted) {
        shiftDragRef.current(shifted)
        place()
      } else {
        expected = row.scrollLeft
      }
    }
    const onEnter = () => {
      if (canHover) hovering = true
    }
    // The pause after a tap or a scroll is for touch, where nothing says the finger is
    // done. A mouse that leaves the row is done, so the drift starts again right away.
    const onLeave = (e: PointerEvent) => {
      hovering = false
      if (e.pointerType === 'mouse') pausedUntil = 0
    }
    const resize = new ResizeObserver(() => {
      setWidth = firstSet.offsetWidth
      wrap()
      place()
    })
    resize.observe(firstSet)
    row.addEventListener('scroll', onScroll, { passive: true })
    row.addEventListener('touchstart', pause, { passive: true })
    row.addEventListener('wheel', pause, { passive: true })
    row.addEventListener('pointerenter', onEnter)
    row.addEventListener('pointerleave', onLeave)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      row.removeEventListener('scroll', onScroll)
      row.removeEventListener('touchstart', pause)
      row.removeEventListener('wheel', pause)
      row.removeEventListener('pointerenter', onEnter)
      row.removeEventListener('pointerleave', onLeave)
    }
  }, [])

  // Mouse drag to scroll (touch scrolls natively). A drag doesn't count as a tap.
  const onPointerDown = (e: React.PointerEvent) => {
    const row = rowRef.current
    if (e.pointerType !== 'mouse' || e.button !== 0 || !row) return
    drag.current = { startX: e.clientX, startScroll: row.scrollLeft, moved: false }
    const move = (ev: PointerEvent) => {
      const d = drag.current
      if (!d) return
      const dx = ev.clientX - d.startX
      if (Math.abs(dx) > 4) d.moved = true
      if (d.moved) row.scrollLeft = d.startScroll - dx
    }
    const up = () => {
      if (drag.current?.moved) {
        suppressClick.current = true
        setTimeout(() => {
          suppressClick.current = false
        }, 0)
      }
      // No pause: while the mouse is over the row, hovering holds it still, and a drag
      // let go outside the row is over.
      drag.current = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const toggle = (id: VibeId) => {
    if (suppressClick.current) return
    pauseRef.current()
    onChange(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id])
  }

  return (
    <div
      ref={rowRef}
      className="vibe-row"
      role="group"
      aria-label="Filter events by vibe"
      onPointerDown={onPointerDown}
    >
      {Array.from({ length: COPIES }, (_, copy) => (
        <span key={copy} ref={copy === 0 ? firstSetRef : undefined} className="vibe-row-set" aria-hidden={copy > 0 || undefined}>
          {VIBES.map((vibe) => {
            const on = selected.includes(vibe.id)
            return (
              <button
                key={vibe.id}
                type="button"
                className={on ? 'vibe-chip active' : 'vibe-chip'}
                aria-pressed={on}
                tabIndex={copy > 0 ? -1 : undefined}
                onClick={() => toggle(vibe.id)}
                draggable={false}
              >
                {vibe.label}
              </button>
            )
          })}
        </span>
      ))}
    </div>
  )
}

type ChipDialogProps<Id extends string> = {
  title: string
  subtitle: string
  options: readonly { id: Id; label: string }[]
  selected: Id[]
  onChange: (next: Id[]) => void
  onClose: () => void
}

/** A pop-up of chips that turn on and off as they're tapped. Tap outside or X to close. */
function ChipDialog<Id extends string>({ title, subtitle, options, selected, onChange, onClose }: ChipDialogProps<Id>) {
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const toggle = (id: Id) =>
    onChange(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id])

  return createPortal(
    <motion.div
      className="modal-backdrop chip-dialog-backdrop"
      onClick={onClose}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15 }}
    >
      <motion.div
        className="chip-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chip-dialog-title"
        onClick={(e) => e.stopPropagation()}
        initial={{ scale: 0.94, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 460, damping: 32 }}
      >
        <button ref={closeRef} type="button" className="chip-dialog-close" onClick={onClose} aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
            <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        <h2 id="chip-dialog-title">{title}</h2>
        <p className="chip-dialog-subtitle">{subtitle}</p>
        <div className="chip-dialog-options" role="group" aria-label={title}>
          {options.map((option) => {
            const on = selected.includes(option.id)
            return (
              <button
                key={option.id}
                type="button"
                className={on ? 'vibe-chip active' : 'vibe-chip'}
                aria-pressed={on}
                onClick={() => toggle(option.id)}
              >
                {option.label}
              </button>
            )
          })}
        </div>
        <div className="chip-dialog-footer">
          <button
            type="button"
            className="chip-dialog-clear"
            onClick={() => onChange([])}
            disabled={selected.length === 0}
          >
            Clear all
          </button>
          <button type="button" className="btn btn-primary chip-dialog-done" onClick={onClose}>
            Done
          </button>
        </div>
      </motion.div>
    </motion.div>,
    document.body,
  )
}
