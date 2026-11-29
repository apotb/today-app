import type { EventItem } from '../types/models'
import { ageRestrictionLabel } from '../lib/age'

/** Corner label on the photo. Visible text is also what a screen reader hears. */
export function AgeCornerBadge({ ageMin }: { ageMin: EventItem['age_min'] }) {
  const label = ageRestrictionLabel(ageMin)
  if (!label) return null
  return <span className="age-badge">{label}</span>
}
