import { CATEGORY_OPTIONS, type EventCategory } from '../types/models'

/**
 * The broad kinds of events people pick from: on the onboarding screen and in the
 * Home filter. Each covers one or more event categories, so the categories events
 * are stored with (and the server and collector use) don't change.
 */
export const INTERESTS = [
  { id: 'music', label: 'Live music & nightlife', categories: ['music-nightlife'] },
  { id: 'sports', label: 'Sports', categories: ['sports-fitness', 'gaming-esports'] },
  { id: 'arts', label: 'Arts, theater & film', categories: ['arts-culture', 'film-media'] },
  { id: 'comedy', label: 'Comedy', categories: ['comedy-improv'] },
  { id: 'food', label: 'Food, drink & markets', categories: ['food-drink', 'markets', 'fashion-popups'] },
  { id: 'festivals', label: 'Festivals & holidays', categories: ['festivals-fairs', 'holidays-seasonal'] },
  { id: 'outdoors', label: 'Outdoors & wellness', categories: ['outdoor-nature', 'wellness-self-care'] },
  { id: 'family', label: 'Family & kids', categories: ['family-friendly'] },
  {
    id: 'community',
    label: 'Community & meetups',
    categories: [
      'social-meetups',
      'volunteering-community',
      'dating-singles',
      'religious-spiritual',
      'activism-politics',
    ],
  },
  {
    id: 'learning',
    label: 'Learning & career',
    categories: [
      'learning-workshops',
      'networking-professional',
      'entrepreneurship-startups',
      'finance-business',
      'tech-ai',
    ],
  },
] as const satisfies readonly { id: string; label: string; categories: readonly EventCategory[] }[]

export type InterestId = (typeof INTERESTS)[number]['id']

const INTEREST_IDS = new Set<string>(INTERESTS.map((interest) => interest.id))

/** Every event category the given interests cover. */
export const categoriesForInterests = (ids: readonly InterestId[]): EventCategory[] =>
  INTERESTS.filter((interest) => ids.includes(interest.id)).flatMap((interest) => interest.categories)

/** Keeps the events in any of the given interests. No interests = everything. */
export function filterByInterests<T extends { category: EventCategory }>(events: T[], ids: readonly InterestId[]) {
  if (ids.length === 0) return events
  const allowed = new Set(categoriesForInterests(ids))
  return events.filter((event) => allowed.has(event.category))
}

const FILTER_STORAGE_KEY = 'today.home.filter'

/** The Home filter the user had on last time. */
export const getStoredInterestFilter = (): InterestId[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((id): id is InterestId => INTEREST_IDS.has(id)) : []
  } catch {
    return []
  }
}

export const saveStoredInterestFilter = (ids: InterestId[]) => {
  try {
    localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(ids))
  } catch {
    /* storage unavailable (private mode): the filter just won't persist */
  }
}

type FlattenCategories<T extends readonly { readonly categories: readonly EventCategory[] }[]> = T extends readonly [
  infer Head extends { readonly categories: readonly EventCategory[] },
  ...infer Rest extends readonly { readonly categories: readonly EventCategory[] }[],
]
  ? [...Head['categories'], ...FlattenCategories<Rest>]
  : []

type ListedCategories = FlattenCategories<typeof INTERESTS>

type HasDuplicate<T extends readonly EventCategory[]> = T extends readonly [
  infer Head extends EventCategory,
  ...infer Rest extends readonly EventCategory[],
]
  ? Head extends Rest[number]
    ? true
    : HasDuplicate<Rest>
  : false

type Expect<T extends true> = T

/** Compile fails when a category is in no interest, or in two. */
export type InterestsCoverCategories = Expect<
  [Exclude<EventCategory, ListedCategories[number]>] extends [never]
    ? HasDuplicate<ListedCategories> extends false
      ? ListedCategories['length'] extends (typeof CATEGORY_OPTIONS)['length']
        ? true
        : false
      : false
    : false
>
