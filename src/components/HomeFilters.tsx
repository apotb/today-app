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
}

/**
 * The row above the Home deck: a Filter button (kinds of events) and the vibe chips,
 * which drift slowly across the row. Either one opens a pop-up to choose from.
 */
export function HomeFilters({ vibes, onVibesChange, filter, onFilterChange }: Props) {
  const [open, setOpen] = useState<'vibes' | 'filter' | null>(null)
  const vibeSummary = vibes.length
    ? `Vibes: ${VIBES.filter((v) => vibes.includes(v.id))
        .map((v) => v.label)
        .join(', ')}. Change vibes`
    : 'Choose vibes'

  // Three copies, so the row loops without a gap on wide screens too.
  const chipSet = (copy: number) => (
    <span key={copy} className="vibe-marquee-set">
      {VIBES.map((vibe) => (
        <span key={vibe.id} className={vibes.includes(vibe.id) ? 'vibe-chip active' : 'vibe-chip'}>
          {vibe.label}
        </span>
      ))}
    </span>
  )

  return (
    <div className="home-filters">
      <button
        type="button"
        className={filter.length ? 'home-filter-btn active' : 'home-filter-btn'}
        onClick={() => setOpen('filter')}
        aria-label={filter.length ? `Filter, ${filter.length} on` : 'Filter'}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M2 4h12M4.5 8h7M7 12h2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
        Filter
        {filter.length ? <span className="home-filter-count">{filter.length}</span> : null}
      </button>
      <button type="button" className="vibe-marquee" onClick={() => setOpen('vibes')} aria-label={vibeSummary}>
        <span className="vibe-marquee-track" aria-hidden="true">
          {[0, 1, 2].map(chipSet)}
        </span>
      </button>
      {open === 'vibes' ? (
        <ChipDialog
          title="Vibes"
          subtitle="What are you in the mood for?"
          options={VIBES}
          selected={vibes}
          onChange={onVibesChange}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {open === 'filter' ? (
        <ChipDialog
          title="Filter"
          subtitle="Only show these kinds of events."
          options={INTERESTS}
          selected={filter}
          onChange={onFilterChange}
          onClose={() => setOpen(null)}
        />
      ) : null}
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
