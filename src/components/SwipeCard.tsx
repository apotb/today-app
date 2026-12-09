import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  animate,
  motion,
  useAnimation,
  useMotionValue,
  useMotionValueEvent,
  useTransform,
  type AnimationPlaybackControlsWithThen,
  type PanInfo,
} from 'framer-motion'
import type { EventItem } from '../types/models'
import { formatCardWhen, formatVenueAndPrice } from '../lib/format'
import type { ExpandOrigin } from './EventExpandPage'
import { AgeCornerBadge } from './AgeCornerBadge'
import { celebrateFirstLike } from '../lib/confetti'
import { EventBadges } from './EventBadges'

type IntroHint = 'right' | 'left' | 'up' | null

type Props = {
  event: EventItem
  onSwipe: (direction: 'left' | 'right') => Promise<void> | void
  onOpenDetails?: (origin: ExpandOrigin) => void
  showDesktopNav?: boolean
  /** Fills viewport height on Home (mobile deck layout). */
  deckLayout?: boolean
  /** Hide the card while its expanded page is opening or flying off. */
  concealed?: boolean
  /** Expanded details are open, so this card should ignore swipes and arrow keys. */
  detailsOpen?: boolean
  /** Play the one-shot swipe demo on this card. Input stays off until it finishes. */
  playIntro?: boolean
  /** Called only when the intro sequence finishes. Unmounting mid-sequence does not call this. */
  onIntroComplete?: () => void
  /** While nothing is happening on screen, bounce the card now and then to hint at swipe-up. */
  teaseIdle?: boolean
}

const SWIPE_THRESHOLD = 120
const SWIPE_UP_THRESHOLD = 72
/** LET'S GO / NOT TODAY dissolve on release, instead of vanishing with the card. */
const STAMP_FADE_S = 0.18
/** Arrow buttons put the stamp up with no drag, so it stays readable before that fade. */
const STAMP_BUTTON_HOLD_S = 0.4

function ChevronUp() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M6 14.5 12 8.5l6 6"
        stroke="currentColor"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const nudgeSpring = { type: 'spring' as const, stiffness: 320, damping: 22 }
const nudgeReturn = { duration: 0.28, ease: 'easeOut' as const }

/** Idle bounce: after this long with no taps, keys, or scrolling, and again every this long. */
const TEASE_EVERY_MS = 5000
/**
 * Two small hops up (there's more above), then two left and two right (swipe either
 * way), with a pause between directions. The side hops stay under the 20px where the
 * swipe stamps start to show.
 */
const twoHops = { duration: 1.1, times: [0, 0.25, 0.5, 0.72, 1], ease: 'easeInOut' as const }
const teaseSteps = [
  { y: [0, -18, 0, -8, 0], transition: twoHops },
  { x: [0, -14, 0, -7, 0], transition: twoHops },
  { x: [0, 14, 0, 7, 0], transition: twoHops },
]
/** Pause between the up, left, and right hops. */
const TEASE_STEP_GAP_MS = 450

export function SwipeCard({
  event,
  onSwipe,
  onOpenDetails,
  showDesktopNav,
  deckLayout,
  concealed,
  detailsOpen,
  playIntro = false,
  onIntroComplete,
  teaseIdle = false,
}: Props) {
  const articleRef = useRef<HTMLElement>(null)
  // The axis a drag locked onto: sideways swipes stay level, and swipe-up stays straight.
  const dragAxis = useRef<'x' | 'y' | null>(null)
  const onIntroCompleteRef = useRef(onIntroComplete)
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const controls = useAnimation()
  const rotate = useTransform(x, [-220, 0, 220], [-10, 0, 10])
  // Drag distance drives these. The badges copy them while a finger is down, then
  // fade on their own so a snap-back or the next card doesn't pop them off.
  const liveLikeOpacity = useTransform(x, [20, SWIPE_THRESHOLD], [0, 1])
  const liveNopeOpacity = useTransform(x, [-20, -SWIPE_THRESHOLD], [0, 1])
  const liveLikeScale = useTransform(x, [20, SWIPE_THRESHOLD, 240], [0.55, 1, 1.08])
  const liveNopeScale = useTransform(x, [-20, -SWIPE_THRESHOLD, -240], [0.55, 1, 1.08])
  const likeOpacity = useMotionValue(0)
  const nopeOpacity = useMotionValue(0)
  const likeScale = useMotionValue(0.55)
  const nopeScale = useMotionValue(0.55)
  const stampsFollowDrag = useRef(true)
  const stampFades = useRef<AnimationPlaybackControlsWithThen[]>([])
  // The card lifts off the deck as it is dragged. At rest this matches the
  // .swipe-card shadow in index.css.
  const boxShadow = useTransform([x, y], ([dx, dy]: number[]) => {
    const t = Math.min(Math.hypot(dx, dy) / 160, 1)
    return [
      '0 1px 2px rgba(23, 21, 15, 0.06)',
      `0 ${4 + 6 * t}px ${8 + 12 * t}px -2px rgba(23, 21, 15, ${(0.08 + 0.04 * t).toFixed(3)})`,
      `0 ${18 + 22 * t}px ${36 + 28 * t}px -12px rgba(23, 21, 15, ${(0.2 + 0.1 * t).toFixed(3)})`,
    ].join(', ')
  })
  useMotionValueEvent(liveLikeOpacity, 'change', (value) => {
    if (stampsFollowDrag.current) likeOpacity.set(value)
  })
  useMotionValueEvent(liveNopeOpacity, 'change', (value) => {
    if (stampsFollowDrag.current) nopeOpacity.set(value)
  })
  useMotionValueEvent(liveLikeScale, 'change', (value) => {
    if (stampsFollowDrag.current) likeScale.set(value)
  })
  useMotionValueEvent(liveNopeScale, 'change', (value) => {
    if (stampsFollowDrag.current) nopeScale.set(value)
  })

  const [animating, setAnimating] = useState(false)
  const [imageReady, setImageReady] = useState(false)
  const [introActive, setIntroActive] = useState(playIntro)
  const [introHint, setIntroHint] = useState<IntroHint>(null)

  useEffect(() => {
    onIntroCompleteRef.current = onIntroComplete
  }, [onIntroComplete])

  useEffect(() => {
    if (!playIntro || !imageReady) return
    let cancelled = false
    const run = async () => {
      await wait(450)
      if (cancelled) return
      setIntroHint('right')
      await controls.start({
        x: 78,
        rotate: 5,
        transition: nudgeSpring,
      })
      await wait(1400)
      if (cancelled) return
      setIntroHint(null)
      await controls.start({ x: 0, rotate: 0, transition: nudgeReturn })
      await wait(400)
      if (cancelled) return
      setIntroHint('left')
      await controls.start({
        x: -78,
        rotate: -5,
        transition: nudgeSpring,
      })
      await wait(1400)
      if (cancelled) return
      setIntroHint(null)
      await controls.start({ x: 0, y: 0, rotate: 0, transition: nudgeReturn })
      await wait(400)
      if (cancelled) return
      setIntroHint('up')
      await controls.start({
        y: -52,
        x: 0,
        rotate: 0,
        transition: nudgeSpring,
      })
      await wait(1400)
      if (cancelled) return
      setIntroHint(null)
      await controls.start({ x: 0, y: 0, rotate: 0, transition: nudgeReturn })
      if (cancelled) return
      x.set(0)
      y.set(0)
      controls.set({ x: 0, y: 0, rotate: 0, opacity: 1 })
      setIntroActive(false)
      onIntroCompleteRef.current?.()
    }
    void run()
    return () => {
      cancelled = true
      setIntroHint(null)
    }
  }, [playIntro, imageReady, controls, x, y])

  // Idle tease. Any tap, key, or scroll stops a bounce in progress and restarts the wait,
  // so a bounce never fights a drag or a swipe.
  const canTease = teaseIdle && imageReady && !introActive && !animating && !detailsOpen && !concealed
  useEffect(() => {
    if (!canTease || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let bouncing = false
    let cancelled = false
    // Bumped to abandon a bounce partway through its steps.
    let run = 0
    const schedule = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(() => void bounce(), ms)
    }
    const bounce = async () => {
      const id = ++run
      bouncing = true
      for (const [i, step] of teaseSteps.entries()) {
        if (i > 0) await wait(TEASE_STEP_GAP_MS)
        if (id !== run) return
        await controls.start(step)
        if (id !== run) return
      }
      bouncing = false
      if (!cancelled) schedule(TEASE_EVERY_MS)
    }
    const stopBounce = () => {
      run += 1
      if (bouncing) {
        controls.stop()
        bouncing = false
        x.set(0)
        y.set(0)
      }
    }
    const onActivity = () => {
      stopBounce()
      schedule(TEASE_EVERY_MS)
    }
    const activity = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
    for (const type of activity) window.addEventListener(type, onActivity, { capture: true, passive: true })
    schedule(TEASE_EVERY_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
      for (const type of activity) window.removeEventListener(type, onActivity, { capture: true })
      stopBounce()
    }
  }, [canTease, controls, x, y])

  const followStamps = useCallback(() => {
    for (const fade of stampFades.current) fade.stop()
    stampFades.current = []
    stampsFollowDrag.current = true
    likeOpacity.set(liveLikeOpacity.get())
    nopeOpacity.set(liveNopeOpacity.get())
    likeScale.set(liveLikeScale.get())
    nopeScale.set(liveNopeScale.get())
  }, [
    likeOpacity,
    nopeOpacity,
    likeScale,
    nopeScale,
    liveLikeOpacity,
    liveNopeOpacity,
    liveLikeScale,
    liveNopeScale,
  ])

  const fadeStamps = useCallback(() => {
    stampsFollowDrag.current = false
    for (const fade of stampFades.current) fade.stop()
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const transition = { duration: reduce ? 0.01 : STAMP_FADE_S, ease: 'easeOut' as const }
    stampFades.current = [animate(likeOpacity, 0, transition), animate(nopeOpacity, 0, transition)]
  }, [likeOpacity, nopeOpacity])

  useEffect(() => {
    const fades = stampFades
    return () => {
      for (const fade of fades.current) fade.stop()
    }
  }, [])

  const triggerSwipe = useCallback(
    async (direction: 'left' | 'right') => {
      if (animating || !imageReady || introActive) return
      setAnimating(true)
      // A drag leaves the stamp on screen, so it can fade immediately. The arrow
      // buttons do not, so hold that side's stamp up briefly, then fade it the same way.
      const fromButton = likeOpacity.get() < 0.5 && nopeOpacity.get() < 0.5
      if (fromButton) {
        for (const fade of stampFades.current) fade.stop()
        stampFades.current = []
        stampsFollowDrag.current = false
        if (direction === 'right') {
          likeOpacity.set(1)
          likeScale.set(1)
        } else {
          nopeOpacity.set(1)
          nopeScale.set(1)
        }
      } else {
        fadeStamps()
      }
      const targetX = direction === 'right' ? 420 : -420
      const targetRotate = direction === 'right' ? 14 : -14
      // Only the first like: a wide cone from most of the card's right edge (where it sits
      // at rest), up and across it. An event with several showings waits until the user
      // picks them, so cancelling the picker doesn't use up the celebration.
      let celebrate: (() => void) | null = null
      const rect = direction === 'right' ? articleRef.current?.getBoundingClientRect() : null
      if (rect) {
        const originX = rect.right - x.get()
        const originY = rect.top - y.get() + rect.height * 0.55
        celebrate = () =>
          celebrateFirstLike(originX, originY, { aimDeg: -150, spreadDeg: 95, originHeight: rect.height * 0.7 })
      }
      const asksForShowings = (event.showings?.length ?? 0) > 1
      if (celebrate && !asksForShowings) celebrate()
      try {
        const flight = controls.start({
          x: targetX,
          y: 0,
          rotate: targetRotate,
          opacity: 0,
          transition: { duration: 0.22, ease: 'easeOut' },
        })
        if (fromButton && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          await wait(STAMP_BUTTON_HOLD_S * 1000)
          fadeStamps()
          await wait(STAMP_FADE_S * 1000)
        } else if (fromButton) {
          fadeStamps()
        }
        await flight
        await onSwipe(direction)
        if (celebrate && asksForShowings) celebrate()
        // Do not reset motion state here: parent replaces this card by key — resetting snaps the
        // OLD event/image back visible for a frame before unmount (the “flash” users saw).
      } catch {
        x.set(0)
        y.set(0)
        await controls.start({
          x: 0,
          y: 0,
          rotate: 0,
          opacity: 1,
          transition: { duration: 0.2, ease: 'easeOut' },
        })
      } finally {
        setAnimating(false)
      }
    },
    [
      animating,
      imageReady,
      introActive,
      onSwipe,
      controls,
      x,
      y,
      event.showings,
      fadeStamps,
      likeOpacity,
      nopeOpacity,
      likeScale,
      nopeScale,
    ],
  )

  const openDetails = useCallback(() => {
    const el = articleRef.current
    if (!el || !imageReady || animating || introActive || !onOpenDetails) return
    const rect = el.getBoundingClientRect()
    const image = el.querySelector('.card-image-wrap')?.getBoundingClientRect()
    const origin: ExpandOrigin = {
      top: rect.top,
      left: rect.left,
      width: rect.width,
      height: rect.height,
      radius: 14,
      imageHeight: image?.height ?? rect.height * 0.55,
      fadeContent: false,
    }
    // Paint the expanding page on top of this card before the drag snaps back.
    flushSync(() => onOpenDetails(origin))
  }, [animating, imageReady, introActive, onOpenDetails])

  // The card stays put under the page. Reset any leftover drag while it's hidden.
  useLayoutEffect(() => {
    if (!concealed) return
    x.set(0)
    y.set(0)
    controls.set({ x: 0, y: 0, rotate: 0, opacity: 1 })
  }, [concealed, controls, x, y])

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (!imageReady || detailsOpen || introActive) return
    const axis = dragAxis.current
    dragAxis.current = null
    const ox = axis === 'y' ? 0 : info.offset.x
    const oy = axis === 'x' ? 0 : info.offset.y
    // Detach before the card springs home. A committed swipe fades again in triggerSwipe.
    fadeStamps()
    if (oy < -SWIPE_UP_THRESHOLD && Math.abs(oy) >= Math.abs(ox)) {
      openDetails()
      return
    }
    if (ox > SWIPE_THRESHOLD) {
      void triggerSwipe('right')
      return
    }
    if (ox < -SWIPE_THRESHOLD) {
      void triggerSwipe('left')
    }
  }

  useEffect(() => {
    if (!showDesktopNav || detailsOpen || introActive) return

    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName.toLowerCase()
      return tag === 'input' || tag === 'textarea' || target.isContentEditable
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        void triggerSwipe('left')
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        void triggerSwipe('right')
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        openDetails()
      }
    }

    window.addEventListener('keydown', onKeyDown, { passive: false })
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showDesktopNav, detailsOpen, introActive, openDetails, triggerSwipe])

  const inputLocked = animating || !imageReady || detailsOpen || introActive

  const cardClass = [
    deckLayout ? 'swipe-card home-deck-card' : 'swipe-card',
    concealed ? 'is-concealed' : '',
    introActive ? 'is-intro' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      {/* The stamp stays in the middle of the deck while the card slides under it.
          Hidden during the intro so it doesn't cover the tutorial caption. */}
      {introActive ? null : (
        <div className="swipe-stamps" aria-hidden="true">
          <motion.div className="swipe-badge like" style={{ opacity: likeOpacity, scale: likeScale, rotate: -12 }}>
            Let&apos;s go
          </motion.div>
          <motion.div className="swipe-badge nope" style={{ opacity: nopeOpacity, scale: nopeScale, rotate: 12 }}>
            Not today
          </motion.div>
        </div>
      )}
      <motion.article
        ref={articleRef}
        className={cardClass}
        style={{ x, y, rotate, boxShadow }}
        drag={inputLocked ? false : true}
        dragDirectionLock
        onDragStart={() => {
          dragAxis.current = null
          followStamps()
        }}
        onDirectionLock={(axis) => {
          dragAxis.current = axis
        }}
        // Pulling down does nothing, so the card only gives a little that way.
        dragElastic={{ left: 0.88, right: 0.88, top: 0.88, bottom: 0.15 }}
        dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
        onDragEnd={handleDragEnd}
        whileTap={introActive ? undefined : { cursor: 'grabbing' }}
        initial={{ opacity: 1, scale: 1 }}
        animate={controls}
        exit={{ opacity: 0, x: 200 }}
        transition={{ type: 'spring', stiffness: 250, damping: 22 }}
      >
        <motion.div className="swipe-wash like" style={{ opacity: liveLikeOpacity }} />
        <motion.div className="swipe-wash nope" style={{ opacity: liveNopeOpacity }} />
        <div className="card-image-wrap">
          {!imageReady ? (
            <div className="card-image-skeleton shimmer" aria-busy="true" aria-label="Loading image" />
          ) : null}
          <img
            key={`${event.id}:${event.image_url}`}
            src={event.image_url}
            alt={event.title}
            className="card-image"
            draggable={false}
            onDragStart={(dragEvent) => dragEvent.preventDefault()}
            style={{
              opacity: imageReady ? 1 : 0,
              visibility: imageReady ? 'visible' : 'hidden',
            }}
            decoding="async"
            fetchPriority="high"
            onLoad={() => setImageReady(true)}
            onError={() => setImageReady(true)}
          />
          <div className="image-gradient" />
          {onOpenDetails ? (
            <button
              type="button"
              className="card-details-btn"
              aria-label="Show details"
              onPointerDown={(pointerEvent) => pointerEvent.stopPropagation()}
              onClick={openDetails}
              disabled={introActive}
            >
              <ChevronUp />
            </button>
          ) : null}
          {showDesktopNav ? (
            <div className="image-nav" aria-hidden="false">
              <button
                type="button"
                className="image-nav-btn left"
                onClick={() => void triggerSwipe('left')}
                aria-label="Dislike (left arrow)"
                title="Dislike (←)"
                disabled={inputLocked}
              >
                <span className="image-nav-glyph" aria-hidden="true">
                  ‹
                </span>
              </button>
              <button
                type="button"
                className="image-nav-btn right"
                onClick={() => void triggerSwipe('right')}
                aria-label="Like (right arrow)"
                title="Like (→)"
                disabled={inputLocked}
              >
                <span className="image-nav-glyph" aria-hidden="true">
                  ›
                </span>
              </button>
            </div>
          ) : null}
          {!deckLayout ? (
            showDesktopNav ? (
              <div className="swipe-hint">Use ← / → keys or click arrows · Swipe up for details</div>
            ) : (
              <div className="swipe-hint swipe-hint-mobile">Swipe up for details</div>
            )
          ) : null}
          <AgeCornerBadge ageMin={event.age_min} />
        </div>
        <div className="card-body" style={{ opacity: imageReady ? 1 : 0 }}>
          <p className="card-when">{formatCardWhen(event)}</p>
          <h2 className="card-title">{event.title}</h2>
          <p className="card-where">{formatVenueAndPrice(event.location, event.cost)}</p>
          <EventBadges event={event} />
          {event.description ? (
            <p className="description description-preview">{event.description}</p>
          ) : null}
        </div>
        {introHint === 'right' ? (
          <div className="tutorial-bubble tutorial-bubble-like" role="status">
            Swipe right if you&apos;re interested
          </div>
        ) : null}
        {introHint === 'left' ? (
          <div className="tutorial-bubble tutorial-bubble-nope" role="status">
            Swipe left if you&apos;re not
          </div>
        ) : null}
        {introHint === 'up' ? (
          <div className="tutorial-bubble tutorial-bubble-details" role="status">
            Swipe up for details
          </div>
        ) : null}
      </motion.article>
    </>
  )
}
