/** Label for an age-restricted event. Anything other than 18 or 21 is unlabeled. */
export function ageRestrictionLabel(ageMin: number | null | undefined): '18+' | '21+' | null {
  if (ageMin === 21) return '21+'
  if (ageMin === 18) return '18+'
  return null
}
