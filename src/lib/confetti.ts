import { FIRST_LIKE_CONFETTI_KEY } from './onboardingStorage'

// A short burst of green confetti, drawn on a canvas that removes itself.
// Skipped for people who ask for reduced motion.

const COLORS = ['#00b100', '#007400', '#3fd13f', '#7fdc7f', '#b8ecb8', '#005c00']
const COUNT = 170
const DURATION_MS = 1600
const GRAVITY = 0.32
const DRAG = 0.985

type Piece = {
  x: number
  y: number
  vx: number
  vy: number
  w: number
  h: number
  angle: number
  spin: number
  /** Phase of the flip, so pieces flutter as they fall. */
  flip: number
  color: string
}

type BurstOptions = {
  /** Direction it shoots: 0 is right, -90 is straight up, -150 is up and to the left. */
  aimDeg?: number
  /** How wide the cone opens, in degrees. */
  spreadDeg?: number
  /** Pieces start anywhere along this many px, centered on originY. */
  originHeight?: number
}

/** Bursts confetti from a point on screen, in CSS pixels. */
export function burstConfetti(
  originX: number,
  originY: number,
  { aimDeg = -90, spreadDeg = 50, originHeight = 30 }: BurstOptions = {},
) {
  if (typeof window === 'undefined') return
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = window.innerWidth
  const height = window.innerHeight
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  Object.assign(canvas.style, {
    position: 'fixed',
    inset: '0',
    width: `${width}px`,
    height: `${height}px`,
    pointerEvents: 'none',
    zIndex: '1000',
  })
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.scale(dpr, dpr)
  document.body.append(canvas)

  const pieces: Piece[] = Array.from({ length: COUNT }, () => {
    const angle = (aimDeg + (Math.random() - 0.5) * spreadDeg) * (Math.PI / 180)
    const speed = 9 + Math.random() * 14
    return {
      x: originX + (Math.random() - 0.5) * 10,
      y: originY + (Math.random() - 0.5) * originHeight,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      w: 7 + Math.random() * 7,
      h: 4 + Math.random() * 4,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.4,
      flip: Math.random() * Math.PI * 2,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    }
  })

  const start = performance.now()
  let last = start
  const frame = (now: number) => {
    const elapsed = now - start
    // Steps are in 60fps frames, so speed is the same on 120Hz screens.
    const step = Math.min((now - last) / (1000 / 60), 3)
    last = now
    ctx.clearRect(0, 0, width, height)
    const fade = elapsed > DURATION_MS - 400 ? Math.max(0, (DURATION_MS - elapsed) / 400) : 1
    ctx.globalAlpha = fade
    for (const p of pieces) {
      p.vx *= DRAG ** step
      p.vy = p.vy * DRAG ** step + GRAVITY * step
      p.x += p.vx * step
      p.y += p.vy * step
      p.angle += p.spin * step
      p.flip += 0.18 * step
      ctx.save()
      ctx.translate(p.x, p.y)
      ctx.rotate(p.angle)
      ctx.scale(1, Math.cos(p.flip))
      ctx.fillStyle = p.color
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h)
      ctx.restore()
    }
    if (elapsed < DURATION_MS) requestAnimationFrame(frame)
    else canvas.remove()
  }
  requestAnimationFrame(frame)
}

/**
 * Confetti for the first card someone likes in this browser, to celebrate the first
 * saved event. Later likes get none, so it stays a treat.
 */
export function celebrateFirstLike(originX: number, originY: number, options?: BurstOptions) {
  try {
    if (localStorage.getItem(FIRST_LIKE_CONFETTI_KEY) === '1') return
    localStorage.setItem(FIRST_LIKE_CONFETTI_KEY, '1')
  } catch {
    return
  }
  burstConfetti(originX, originY, options)
}
