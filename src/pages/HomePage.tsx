import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import { EventExpandPage, type ExpandOrigin } from '../components/EventExpandPage'
import { SwipeCard } from '../components/SwipeCard'
import { ShowtimePicker } from '../components/ShowtimePicker'
import { DECK_MAX_DEPTH, DECK_STEP, DeckUnder } from '../components/DeckUnder'
import { useNavigationHints } from '../components/NavigationHintsContext'
import { FEED_REFRESH_EVENT } from '../lib/feedEvents'
import { getSessionId } from '../lib/session'
import type { EventItem } from '../types/models'
import { getStoredLocation } from '../lib/location'
import { useIsDesktop } from '../lib/useIsDesktop'
import {
  getStoredDiscoverySettings,
  onDiscoverySettingsChanged,
  passesAgeFilter,
} from '../lib/discoverySettings'
import { TUTORIAL_SWIPE_KEY } from '../lib/onboardingStorage'
import { HomeFilters } from '../components/HomeFilters'
import { filterByVibes, getStoredVibes, saveStoredVibes, type VibeId } from '../lib/vibes'
import {
  filterByInterests,
  getStoredInterestFilter,
  saveStoredInterestFilter,
  type InterestId,
} from '../lib/interests'

const seriesDedupeKey = (event: EventItem) => {
  const seriesKey = event.series_key?.trim()
  if (seriesKey) return `s:${seriesKey}`
  return `f:${event.title.trim().toLowerCase()}|${event.location.trim().toLowerCase()}`
}

/**
 * One card per event: showings of the same series become a single card in the
 * place of the highest-ranked one, with every showing listed soonest first.
 */
const groupShowings = (list: EventItem[]): EventItem[] => {
  const groups = new Map<string, EventItem[]>()
  for (const event of list) {
    const key = seriesDedupeKey(event)
    const group = groups.get(key)
    if (group) group.push(event)
    else groups.set(key, [event])
  }
  return [...groups.values()].map(([first, ...rest]) => {
    if (rest.length === 0) return { ...first, showings: undefined }
    const showings = [first, ...rest].sort(
      (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
    )
    return { ...first, showings }
  })
}

/** Thrown when the user backs out of the showtime picker, so the card goes back. */
class SwipeCancelled extends Error {}

export function HomePage({ active }: { active: boolean }) {
  const { notifyFirstLike, setSwipeTutorialActive } = useNavigationHints()
  const [events, setEvents] = useState<EventItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [swipeError, setSwipeError] = useState('')
  const [tutorialDismissed, setTutorialDismissed] = useState(
    () => localStorage.getItem(TUTORIAL_SWIPE_KEY) === '1',
  )
  const [detail, setDetail] = useState<{ event: EventItem; origin: ExpandOrigin } | null>(null)
  const [cardConcealed, setCardConcealed] = useState(false)
  const deckRef = useRef<HTMLDivElement>(null)
  const [vibes, setVibes] = useState<VibeId[]>(getStoredVibes)
  const [filter, setFilter] = useState<InterestId[]>(getStoredInterestFilter)
  const [showAge18, setShowAge18] = useState(() => getStoredDiscoverySettings().showAge18)
  const [showAge21, setShowAge21] = useState(() => getStoredDiscoverySettings().showAge21)
  // "Tonight" is judged against the time the feed was loaded.
  const [loadedAtMs, setLoadedAtMs] = useState(() => Date.now())
  // The most recent swipe and the cards it took off the deck, so it can be undone.
  const [lastSwipe, setLastSwipe] = useState<{
    action: 'like' | 'dislike'
    /** The events the swipe was saved on (the picked showings for a like). */
    eventIds: string[]
    removed: EventItem[]
  } | null>(null)
  // The open showtime picker, and how to answer the swipe waiting on it.
  const [picking, setPicking] = useState<{
    event: EventItem
    resolve: (eventIds: string[] | null) => void
  } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const isDesktop = useIsDesktop()
  // Bumps on every deck load, swipe, and undo so a slow discover response cannot
  // overwrite a newer order.
  const rankGen = useRef(0)
  // Other showtimes of a swiped series stay hidden until that swipe is undone or the deck reloads.
  const hiddenSeries = useRef(new Set<string>())

  useEffect(() => {
    if (active) return
    setDetail(null)
    setCardConcealed(false)
  }, [active])

  const loadEvents = useCallback(async () => {
    const gen = ++rankGen.current
    setLoading(true)
    setError('')
    setSwipeError('')
    setLastSwipe(null)
    try {
      const settings = getStoredDiscoverySettings()
      const loc = getStoredLocation()
      if (!loc) {
        throw new Error('Location needed. Open Settings and allow location.')
      }
      await api.syncEvents(getSessionId(), loc, settings.radius, settings.unit)
      const { events: list } = await api.discoverEvents(
        getSessionId(),
        loc,
        settings.radius,
        settings.unit,
      )
      if (gen !== rankGen.current) return
      hiddenSeries.current = new Set()
      setEvents(list)
      setLoadedAtMs(Date.now())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load events.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadEvents()
  }, [loadEvents])

  useEffect(() => {
    const radiusKey = () => {
      const settings = getStoredDiscoverySettings()
      return `${settings.radius}:${settings.unit}`
    }
    let lastRadiusKey = radiusKey()
    return onDiscoverySettingsChanged(() => {
      const next = getStoredDiscoverySettings()
      setShowAge18(next.showAge18)
      setShowAge21(next.showAge21)
      const key = `${next.radius}:${next.unit}`
      if (key === lastRadiusKey) return
      lastRadiusKey = key
      void loadEvents()
    })
  }, [loadEvents])

  useEffect(() => {
    const onRefresh = () => void loadEvents()
    window.addEventListener(FEED_REFRESH_EVENT, onRefresh)
    return () => window.removeEventListener(FEED_REFRESH_EVENT, onRefresh)
  }, [loadEvents])

  const toDeck = useCallback(
    (list: EventItem[]) =>
      filterByInterests(filterByVibes(list, vibes, loadedAtMs), filter).filter((event) =>
        passesAgeFilter(event.age_min, { showAge18, showAge21 }),
      ),
    [vibes, filter, loadedAtMs, showAge18, showAge21],
  )
  const visibleEvents = useMemo(() => groupShowings(toDeck(events)), [events, toDeck])
  const current = visibleEvents[0]
  const deckDepth = Math.min(visibleEvents.length - 1, DECK_MAX_DEPTH)

  const changeVibes = (next: VibeId[]) => {
    setVibes(next)
    saveStoredVibes(next)
  }

  const changeFilter = (next: InterestId[]) => {
    setFilter(next)
    saveStoredInterestFilter(next)
  }

  const narrowed = vibes.length > 0 || filter.length > 0

  const rerankRemaining = async (pinFront: EventItem[] | null) => {
    const gen = ++rankGen.current
    try {
      const settings = getStoredDiscoverySettings()
      const loc = getStoredLocation()
      if (!loc) return
      const { events: list } = await api.discoverEvents(
        getSessionId(),
        loc,
        settings.radius,
        settings.unit,
      )
      if (gen !== rankGen.current) return
      const ranked = list.filter((event) => !hiddenSeries.current.has(seriesDedupeKey(event)))
      if (pinFront?.length) {
        const pinIds = new Set(pinFront.map((event) => event.id))
        setEvents([...pinFront, ...ranked.filter((event) => !pinIds.has(event.id))])
      } else {
        setEvents(ranked)
      }
    } catch {
      // The swipe is already saved. Keep the optimistic order if this refresh fails.
    }
  }

  const measureCard = (): ExpandOrigin | null => {
    const el = deckRef.current?.querySelector('.swipe-card')
    if (!(el instanceof HTMLElement)) return null
    const rect = el.getBoundingClientRect()
    const image = el.querySelector('.card-image-wrap')?.getBoundingClientRect()
    return {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      radius: 14,
      imageHeight: image?.height ?? rect.height * 0.55,
      fadeContent: false,
    }
  }

  const swipe = async (direction: 'left' | 'right', event?: EventItem) => {
    const target = event ?? current
    if (!target) return
    const action = direction === 'right' ? 'like' : 'dislike'
    // A like on an event with several showings asks which ones. A skip covers them all.
    let eventIds = [target.id]
    if (direction === 'right' && target.showings && target.showings.length > 1) {
      const showings = target.showings
      const picked = await new Promise<string[] | null>((resolve) =>
        setPicking({ event: { ...target, showings }, resolve }),
      )
      setPicking(null)
      if (!picked) throw new SwipeCancelled()
      eventIds = picked
    }
    try {
      await api.submitInteraction(getSessionId(), eventIds.length === 1 ? eventIds[0] : eventIds, action)
    } catch (e) {
      setSwipeError("Couldn't save that swipe. Check your connection and try again.")
      // Rethrow so SwipeCard animates the card back into place.
      throw e
    }
    setSwipeError('')
    if (direction === 'right') notifyFirstLike()

    // Remove by id rather than position: with vibes on, the card shown isn't
    // necessarily the first event in the full list. Every showing of the event goes,
    // including ones a vibe filter hid from the card.
    const swipedKey = seriesDedupeKey(target)
    hiddenSeries.current.add(swipedKey)
    const removed = [
      target,
      ...events.filter((e) => e.id !== target.id && seriesDedupeKey(e) === swipedKey),
    ]
    const removedIds = new Set(removed.map((e) => e.id))
    const nextEvents = events.filter((e) => !removedIds.has(e.id))
    setEvents(nextEvents)
    setLastSwipe({ action, eventIds, removed })
    // The card now on screen stays there. The refreshed ranking only reorders the
    // cards behind it, so the one that just appeared doesn't get swapped out.
    const nextVisible = toDeck(nextEvents)[0]
    void rerankRemaining(nextVisible ? [nextVisible] : null)
  }

  const undoLastSwipe = async () => {
    if (!lastSwipe || undoing) return
    const { eventIds } = lastSwipe
    setUndoing(true)
    try {
      await api.undoInteraction(getSessionId(), eventIds.length === 1 ? eventIds[0] : eventIds, lastSwipe.action)
      for (const restored of lastSwipe.removed) hiddenSeries.current.delete(seriesDedupeKey(restored))
      const restoredIds = new Set(lastSwipe.removed.map((e) => e.id))
      // Put the cards back on top of the deck, the undone one first.
      setEvents((prev) => [...lastSwipe.removed, ...prev.filter((e) => !restoredIds.has(e.id))])
      setLastSwipe(null)
      setSwipeError('')
      void rerankRemaining(lastSwipe.removed)
    } catch {
      setSwipeError("Couldn't undo that swipe. Check your connection and try again.")
    } finally {
      setUndoing(false)
    }
  }

  // Lock the other tabs only while a card is about to demonstrate, or is demonstrating.
  // An empty feed or a load error leaves the tabs usable — there is nothing to watch.
  const lockNavForTutorial = !tutorialDismissed && !error && (loading || Boolean(current))

  useEffect(() => {
    setSwipeTutorialActive(active && lockNavForTutorial)
    return () => setSwipeTutorialActive(false)
  }, [active, lockNavForTutorial, setSwipeTutorialActive])

  const completeTutorial = useCallback(() => {
    localStorage.setItem(TUTORIAL_SWIPE_KEY, '1')
    setTutorialDismissed(true)
  }, [])

  if (loading) {
    return (
      <div className="page home-swipe-page">
        <h1>What&apos;s happening today?</h1>
        <p className="status home-loading-copy">Loading events...</p>
        <section className="swipe-card skeleton-card home-deck-card" aria-hidden="true">
          <div className="skeleton-image shimmer" />
          <div className="card-body">
            <div className="skeleton-line short shimmer" />
            <div className="skeleton-line shimmer" />
            <div className="skeleton-line shimmer" />
          </div>
        </section>
      </div>
    )
  }
  if (error) return <p className="error">{error}</p>

  return (
    <div className="page home-swipe-page">
      <h1>What&apos;s happening today?</h1>
      {events.length > 0 ? (
        <HomeFilters
          vibes={vibes}
          onVibesChange={changeVibes}
          filter={filter}
          onFilterChange={changeFilter}
          locked={lockNavForTutorial}
        />
      ) : null}
      {current || lastSwipe ? (
        <p className="home-swipe-hint">
          <button
            type="button"
            className={`home-undo-btn${lastSwipe ? '' : ' is-reserved'}`}
            onClick={() => void undoLastSwipe()}
            disabled={!lastSwipe || undoing}
            aria-hidden={lastSwipe ? undefined : true}
          >
            ↩ Undo {lastSwipe?.action === 'dislike' ? 'skip' : 'like'}
          </button>
        </p>
      ) : null}
      {swipeError ? (
        <p className="error" role="alert">
          {swipeError}
        </p>
      ) : null}
      {current ? (
        <div className="home-deck" style={{ paddingBottom: DECK_STEP * deckDepth }} ref={deckRef}>
          {deckDepth > 0 ? <DeckUnder next={visibleEvents[1]} depth={deckDepth} /> : null}
          <SwipeCard
            key={current.id}
            event={current}
            onSwipe={swipe}
            onOpenDetails={(origin) => {
              setDetail({ event: current, origin })
              setCardConcealed(true)
            }}
            showDesktopNav={isDesktop}
            deckLayout
            concealed={cardConcealed}
            detailsOpen={detail !== null}
            playIntro={!tutorialDismissed}
            onIntroComplete={completeTutorial}
            teaseIdle={active && !detail && !picking}
          />
        </div>
      ) : null}
      {!current && events.length > 0 && narrowed ? (
        <section className="panel home-empty-panel">
          <p>Nothing left that matches these vibes and filters. Try a different mix.</p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              changeVibes([])
              changeFilter([])
            }}
          >
            Clear all
          </button>
        </section>
      ) : null}
      {!current && events.length > 0 && !narrowed ? (
        <section className="panel home-empty-panel">
          <p>Everything left is age-restricted. You can turn 18+ and 21+ events back on in Settings.</p>
        </section>
      ) : null}
      {events.length === 0 ? (
        <section className="panel home-empty-panel">
          <p>No events in your feed window. Try widening radius in Settings or refreshing.</p>
          <button type="button" className="btn btn-primary" onClick={() => void loadEvents()}>
            Refresh
          </button>
        </section>
      ) : null}
      {active && detail ? (
        <EventExpandPage
          event={detail.event}
          origin={detail.origin}
          measureOrigin={measureCard}
          onOpened={() => setCardConcealed(false)}
          onCardShown={() => setCardConcealed(false)}
          onFlyStart={() => setCardConcealed(true)}
          onFlyCancel={() => setCardConcealed(false)}
          onExited={() => {
            setDetail(null)
            setCardConcealed(false)
          }}
          onSwipe={(direction) => swipe(direction, detail.event)}
        />
      ) : null}
      {picking ? (
        <ShowtimePicker
          event={picking.event}
          showings={picking.event.showings ?? [picking.event]}
          onDone={picking.resolve}
        />
      ) : null}
    </div>
  )
}
