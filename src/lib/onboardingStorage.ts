/** Set after the confetti for the first liked card; later likes get none. */
export const FIRST_LIKE_CONFETTI_KEY = 'today.celebrate.firstLikeConfetti'

/** Shown once: demo swipe tutorial on home */
export const TUTORIAL_SWIPE_KEY = 'today.tutorial.swipeDemoComplete'

/** Set once the first-run sign-in screen is skipped or a sign-in succeeds. */
export const WELCOME_SIGN_IN_SEEN_KEY = 'today.welcome.signInSeen'

export const hasSeenWelcomeSignIn = () => {
  try {
    return localStorage.getItem(WELCOME_SIGN_IN_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export const markWelcomeSignInSeen = () => {
  try {
    localStorage.setItem(WELCOME_SIGN_IN_SEEN_KEY, '1')
  } catch {
    /* storage unavailable */
  }
}

/**
 * Set on first like until the user opens the Events tab; then removed.
 */
export const FIRST_LIKE_PENDING_OPEN_EVENTS_KEY = 'today.hint.firstLikePendingOpenEvents'

/**
 * Set once the user opens Events after their first like; never show that flow again.
 */
export const FIRST_LIKE_EVENTS_TAB_COMPLETE_KEY = 'today.hint.firstLikeEventsTabComplete'
