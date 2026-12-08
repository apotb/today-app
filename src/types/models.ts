export const CATEGORY_OPTIONS = [
  { id: 'sports-fitness', name: 'Sports & Fitness' },
  { id: 'arts-culture', name: 'Arts & Culture' },
  { id: 'music-nightlife', name: 'Music & Nightlife' },
  { id: 'food-drink', name: 'Food & Drink' },
  { id: 'volunteering-community', name: 'Volunteering & Community' },
  { id: 'social-meetups', name: 'Social & Meetups' },
  { id: 'dating-singles', name: 'Dating & Singles' },
  { id: 'family-friendly', name: 'Family-Friendly' },
  { id: 'outdoor-nature', name: 'Outdoor & Nature' },
  { id: 'wellness-self-care', name: 'Wellness & Self-Care' },
  { id: 'learning-workshops', name: 'Learning & Workshops' },
  { id: 'networking-professional', name: 'Networking & Professional' },
  { id: 'entrepreneurship-startups', name: 'Entrepreneurship & Startups' },
  { id: 'finance-business', name: 'Finance & Business' },
  { id: 'gaming-esports', name: 'Gaming & Esports' },
  { id: 'tech-ai', name: 'Tech & AI' },
  { id: 'film-media', name: 'Film & Media' },
  { id: 'fashion-popups', name: 'Fashion & Pop-Ups' },
  { id: 'comedy-improv', name: 'Comedy & Improv' },
  { id: 'festivals-fairs', name: 'Festivals & Fairs' },
  { id: 'holidays-seasonal', name: 'Holidays & Seasonal Events' },
  { id: 'markets', name: 'Markets' },
  { id: 'religious-spiritual', name: 'Religious & Spiritual' },
  { id: 'activism-politics', name: 'Activism & Politics' },
] as const

export type EventCategory = (typeof CATEGORY_OPTIONS)[number]['id']

export type EventItem = {
  id: string
  title: string
  description: string
  starts_at: string
  ends_at: string
  cost: number | null
  image_url: string
  category: EventCategory
  /** 18 or 21 when the event is age-restricted. Empty otherwise. */
  age_min?: 18 | 21 | null
  location: string
  address?: string | null
  source_url?: string | null
  /** Same series / recurring show; used to hide other showtimes after a like */
  series_key?: string | null
  attendance_status?: 'attended' | 'missed' | null
  latitude?: number | null
  longitude?: number | null
  /** Miles from the location sent with discover. Used when coordinates are missing. */
  distanceMiles?: number | null
  /**
   * Home deck only: every showing of this event in the feed, soonest first, when
   * there is more than one. The card stands for all of them.
   */
  showings?: EventItem[]
}
