import { useState } from 'react'
import { categoriesForInterests, INTERESTS, type InterestId } from '../lib/interests'
import type { EventCategory } from '../types/models'

type Props = {
  /** The event categories the picked interests cover. Empty means no preference. */
  onSubmit: (categories: EventCategory[]) => Promise<void>
}

export function PreferenceQuiz({ onSubmit }: Props) {
  const [selected, setSelected] = useState<InterestId[]>([])
  const [saving, setSaving] = useState<'picked' | 'none' | null>(null)
  const [error, setError] = useState('')

  const toggle = (id: InterestId) => {
    setError('')
    setSelected((current) => (current.includes(id) ? current.filter((c) => c !== id) : [...current, id]))
  }

  const finish = async (choice: 'picked' | 'none') => {
    setSaving(choice)
    setError('')
    try {
      await onSubmit(choice === 'none' ? [] : categoriesForInterests(selected))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save preferences.')
    } finally {
      setSaving(null)
    }
  }

  return (
    <section className="onboarding-panel categories-step">
      <header className="categories-header">
        <h1>What are you into?</h1>
        <p className="status categories-help">
          Pick a few. You&apos;ll still see some other things, and your swipes teach Today what you like.
        </p>
      </header>
      <div className="category-scroll">
        <div className="category-list" role="group" aria-label="Interests">
          {INTERESTS.map((interest) => {
            const active = selected.includes(interest.id)
            return (
              <button
                key={interest.id}
                type="button"
                className={`category-card ${active ? 'active' : ''}`}
                aria-pressed={active}
                onClick={() => toggle(interest.id)}
                disabled={saving !== null}
              >
                <span className="category-name">{interest.label}</span>
                <span className={`category-check ${active ? 'on' : ''}`} aria-hidden="true">
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
                    <path
                      d="M2.5 6.2 4.8 8.5 9.5 3.5"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="categories-footer">
        {error ? <p className="error">{error}</p> : null}
        <button
          type="button"
          className="btn btn-primary categories-continue"
          onClick={() => void finish('picked')}
          disabled={saving !== null || selected.length === 0}
        >
          {saving === 'picked' ? 'Saving...' : selected.length === 0 ? 'Pick at least one' : 'See events'}
        </button>
        <button
          type="button"
          className="btn btn-ghost categories-continue categories-skip"
          onClick={() => void finish('none')}
          disabled={saving !== null}
        >
          {saving === 'none' ? 'Saving...' : 'No preference, show me everything'}
        </button>
      </div>
    </section>
  )
}
