import type { EventItem } from '../types/models'

/** Most cards drawn under the top one. */
export const DECK_MAX_DEPTH = 3
/** How far each card under the top one shows past the card above it, in px. */
export const DECK_STEP = 6

/** Cards under the top one: the next event, blurred, then plain card backs. */
export function DeckUnder({ next, depth }: { next: EventItem; depth: number }) {
  const layers = Array.from({ length: depth }, (_, i) => i + 1)
  return (
    <div className="deck-under" aria-hidden="true">
      {layers.map((i) => (
        <div
          key={i}
          className={`deck-under-card deck-under-card-${i}`}
          style={{
            left: 8 * i,
            right: 8 * i,
            top: 8 + DECK_STEP * i,
            bottom: DECK_STEP * (depth - i),
            zIndex: DECK_MAX_DEPTH + 1 - i,
          }}
        >
          {i === 1 ? (
            <>
              <div className="deck-under-image">
                {next.image_url ? <img src={next.image_url} alt="" draggable={false} /> : null}
              </div>
              <div className="deck-under-body">
                <span className="deck-under-line deck-under-when" />
                <span className="deck-under-line deck-under-title" />
                <span className="deck-under-line deck-under-where" />
              </div>
            </>
          ) : null}
        </div>
      ))}
    </div>
  )
}
