/**
 * Ticketmaster only says whether an age rule is enforced. Wording in the title
 * or notes decides 21+ versus 18+, and 21+ wins when both appear.
 */

const agePattern = (age) =>
  new RegExp(
    [
      // "21+" is an age mark. "21 + $3" is a door price, so the plus cannot introduce money.
      `\\b${age}\\s*\\+(?!\\s*\\$)`,
      `\\b${age}\\s*(?:and|&|or)\\s*(?:over|older)\\b`,
      `\\bmust be (?:at least )?${age}\\b`,
    ].join('|'),
    'i',
  )

const AGE_21 = agePattern(21)
const AGE_18 = agePattern(18)

export const isLegalAgeEnforced = (value) => {
  if (value === true || value === 1) return true
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    return normalized === 'true' || normalized === 'yes'
  }
  return false
}

/** 21 when the text is 21+, 18 when it is 18+ and not 21+, otherwise null. */
export const ageMinFromText = (text) => {
  const value = String(text ?? '')
  if (AGE_21.test(value)) return 21
  if (AGE_18.test(value)) return 18
  return null
}

export const detectAgeMin = ({ title = '', notes = '', legalAgeEnforced } = {}) => {
  const fromText = ageMinFromText(`${title} ${notes}`)
  if (fromText === 21) return 21
  if (isLegalAgeEnforced(legalAgeEnforced)) return 18
  return fromText
}
