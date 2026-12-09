import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { SignInSheet } from '../components/SignInSheet'
import { api, type AuthUser } from '../api/client'
import {
  getStoredLocation,
  requestBrowserLocation,
  saveStoredLocation,
} from '../lib/location'
import { dispatchFeedRefresh } from '../lib/feedEvents'
import { getAuthToken, getSessionId, resetEverythingLocal, resetLocalAccount } from '../lib/session'
import { enableReminders, getReminderPermission, onRemindersChanged } from '../lib/notifications'
import {
  MAX_RADIUS,
  MIN_RADIUS,
  convertRadius,
  getStoredDiscoverySettings,
  saveDiscoverySettings,
  type DistanceUnit,
} from '../lib/discoverySettings'

export function SettingsPage() {
  const existingDiscovery = getStoredDiscoverySettings()
  const [radius, setRadius] = useState(existingDiscovery.radius)
  const [unit, setUnit] = useState<DistanceUnit>(existingDiscovery.unit)
  const [confirmation, setConfirmation] = useState<'radius' | 'location' | 'feed' | null>(null)
  const [error, setError] = useState('')
  const [feedRefreshing, setFeedRefreshing] = useState(false)
  const [confirmingReset, setConfirmingReset] = useState<'account' | 'everything' | null>(null)
  const [resetting, setResetting] = useState(false)
  const cancelResetRef = useRef<HTMLButtonElement>(null)

  const [showAge18, setShowAge18] = useState(existingDiscovery.showAge18)
  const [showAge21, setShowAge21] = useState(existingDiscovery.showAge21)
  const [account, setAccount] = useState<AuthUser | null>(null)
  const [accountReady, setAccountReady] = useState(() => !getAuthToken())
  const [signInOpen, setSignInOpen] = useState(false)

  useEffect(() => {
    if (!getAuthToken()) return
    let cancelled = false
    const load = async () => {
      try {
        const me = await api.authMe()
        if (!cancelled) setAccount(me.user)
      } catch {
        if (!cancelled) setAccount(null)
      } finally {
        if (!cancelled) setAccountReady(true)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const saveRadius = () => {
    saveDiscoverySettings({ ...getStoredDiscoverySettings(), radius, unit })
    setError('')
    setConfirmation('radius')
  }

  const changeUnit = (next: DistanceUnit) => {
    if (next === unit) return
    // The unit saves right away, but the radius only saves with "Save radius". Convert
    // the saved radius for storage and the slider's (maybe unsaved) value for display.
    const saved = getStoredDiscoverySettings()
    saveDiscoverySettings({
      ...saved,
      radius: convertRadius(saved.radius, saved.unit, next),
      unit: next,
    })
    setRadius(convertRadius(radius, unit, next))
    setUnit(next)
    setError('')
  }

  const setAgeShown = (key: 'showAge18' | 'showAge21', shown: boolean) => {
    const next = { ...getStoredDiscoverySettings(), [key]: shown }
    setShowAge18(next.showAge18)
    setShowAge21(next.showAge21)
    saveDiscoverySettings(next)
    setError('')
  }

  const enableLocation = async () => {
    try {
      const location = await requestBrowserLocation()
      saveStoredLocation(location)
      // Home keeps showing the old area's deck until it reloads for the new location.
      dispatchFeedRefresh()
      setError('')
      setConfirmation('location')
    } catch (e) {
      setConfirmation((current) => (current === 'location' ? null : current))
      setError(e instanceof Error ? e.message : 'Unable to enable location.')
    }
  }

  const refreshEventFeed = async () => {
    const loc = getStoredLocation()
    if (!loc) {
      setConfirmation((current) => (current === 'feed' ? null : current))
      setError('Allow location first, then refresh.')
      return
    }
    setFeedRefreshing(true)
    setError('')
    try {
      const settings = getStoredDiscoverySettings()
      await api.syncEvents(getSessionId(), loc, settings.radius, settings.unit, true)
      dispatchFeedRefresh()
      setConfirmation('feed')
    } catch (e) {
      setConfirmation((current) => (current === 'feed' ? null : current))
      setError(e instanceof Error ? e.message : 'Could not refresh feed.')
    } finally {
      setFeedRefreshing(false)
    }
  }

  useEffect(() => {
    if (!confirmingReset) return
    cancelResetRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !resetting) setConfirmingReset(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmingReset, resetting])

  const resetAccount = async () => {
    setResetting(true)
    setError('')
    setConfirmation(null)
    try {
      await api.resetAccount(getSessionId())
      resetLocalAccount()
      window.location.assign('/')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset account.')
      setResetting(false)
    }
  }

  const resetEverything = async () => {
    setResetting(true)
    setError('')
    setConfirmation(null)
    try {
      await api.resetAccount(getSessionId())
      resetEverythingLocal()
      window.location.assign('/')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset everything.')
      setResetting(false)
    }
  }

  const resetCopy =
    confirmingReset === 'everything'
      ? {
          titleId: 'reset-everything-title',
          descId: 'reset-everything-desc',
          title: 'Reset everything?',
          description:
            'This clears your interests, swipes, saved events, location, distance and age-restriction settings, and tutorials. The app will open like a first visit.',
          confirm: 'Reset everything',
          pending: 'Resetting…',
          run: resetEverything,
        }
      : {
          titleId: 'reset-account-title',
          descId: 'reset-account-desc',
          title: 'Reset your account?',
          description: getAuthToken()
            ? 'This clears your interests, swipes, and saved events. You’ll stay signed in.'
            : 'This clears your interests, swipes, and saved events.',
          confirm: 'Reset account',
          pending: 'Resetting…',
          run: resetAccount,
        }

  return (
    <div className="page settings-page">
      <h1>Settings</h1>
      {error ? (
        <p className="error settings-feedback" role="alert">
          {error}
        </p>
      ) : null}
      <div className="settings-stack">
        <section className="panel settings-panel">
          <h2>Account</h2>
          {account ? (
            <p>Signed in as {account.displayName || account.email || account.phone || 'your account'}.</p>
          ) : (
            <p>Sign in to keep your likes and saved events when you switch devices.</p>
          )}
          <div className="settings-action-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!accountReady}
              onClick={() => setSignInOpen(true)}
            >
              {account ? 'Manage sign-in' : 'Sign in'}
            </button>
          </div>
        </section>
        <section className="panel settings-panel">
          <h2>Discovery radius</h2>
          <div className="radius-slider">
            <div className="radius-slider-label">
              <label htmlFor="discovery-radius">Distance</label>
              <strong>
                {radius} {unit}
              </strong>
            </div>
            <input
              id="discovery-radius"
              type="range"
              min={MIN_RADIUS[unit]}
              max={MAX_RADIUS[unit]}
              step={1}
              value={radius}
              onChange={(e) => setRadius(Number(e.target.value))}
              aria-valuetext={`${radius} ${unit}`}
              style={
                {
                  '--radius-ratio': String(
                    (radius - MIN_RADIUS[unit]) / (MAX_RADIUS[unit] - MIN_RADIUS[unit]),
                  ),
                } as CSSProperties
              }
            />
            <div className="radius-slider-scale" aria-hidden="true">
              <span>{MIN_RADIUS[unit]}</span>
              <span>{MAX_RADIUS[unit]}</span>
            </div>
          </div>
          <div className="settings-actions settings-action-row">
            <button type="button" className="btn btn-primary" onClick={saveRadius}>
              Save radius
            </button>
            {confirmation === 'radius' ? (
              <p className="status settings-inline-status" role="status">
                Discovery radius saved.
              </p>
            ) : null}
          </div>
        </section>
        <section className="panel settings-panel">
          <h2>Distance unit</h2>
          <div className="unit-toggle" role="group" aria-label="Distance unit">
            <button
              type="button"
              className={unit === 'miles' ? 'is-active' : undefined}
              aria-pressed={unit === 'miles'}
              onClick={() => changeUnit('miles')}
            >
              Miles
            </button>
            <button
              type="button"
              className={unit === 'km' ? 'is-active' : undefined}
              aria-pressed={unit === 'km'}
              onClick={() => changeUnit('km')}
            >
              Km
            </button>
          </div>
        </section>
        <section className="panel settings-panel">
          <h2>Age-restricted events</h2>
          <p>Shown in the swipe deck unless you turn them off. Events you already saved stay on your calendar.</p>
          <div className="age-switch-list">
            <AgeSwitch
              label="18+ events"
              checked={showAge18}
              onChange={(shown) => setAgeShown('showAge18', shown)}
            />
            <AgeSwitch
              label="21+ events"
              checked={showAge21}
              onChange={(shown) => setAgeShown('showAge21', shown)}
            />
          </div>
        </section>
        <RemindersPanel />
        <section className="panel settings-panel">
          <h2>Location</h2>
          <p>Useful if you're seeing events far away from you.</p>
          <div className="settings-action-row">
            <button type="button" className="btn btn-secondary" onClick={() => void enableLocation()}>
              Update location
            </button>
            {confirmation === 'location' ? (
              <p className="status settings-inline-status" role="status">
                Location updated.
              </p>
            ) : null}
          </div>
        </section>
        <section className="panel settings-panel">
          <h2>Event feed</h2>
          <p>Useful if events look missing or out of date.</p>
          <div className="settings-action-row">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={feedRefreshing}
              onClick={() => void refreshEventFeed()}
            >
              {feedRefreshing ? 'Refreshing…' : 'Refresh event feed'}
            </button>
            {confirmation === 'feed' ? (
              <p className="status settings-inline-status" role="status">
                Event feed refreshed.
              </p>
            ) : null}
          </div>
        </section>
      </div>
      <div className="settings-reset">
        <button
          type="button"
          className="btn btn-danger"
          disabled={confirmingReset !== null || resetting}
          onClick={() => {
            setError('')
            setConfirmingReset('account')
          }}
        >
          Reset account
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={confirmingReset !== null || resetting}
          onClick={() => {
            setError('')
            setConfirmingReset('everything')
          }}
        >
          DEV: Reset Everything
        </button>
      </div>
      {confirmingReset
        ? createPortal(
            <div
              className="modal-backdrop settings-reset-backdrop"
              onClick={() => {
                if (!resetting) setConfirmingReset(null)
              }}
            >
              <div
                className="settings-reset-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby={resetCopy.titleId}
                aria-describedby={resetCopy.descId}
                onClick={(event) => event.stopPropagation()}
              >
                <h2 id={resetCopy.titleId}>{resetCopy.title}</h2>
                <p id={resetCopy.descId}>{resetCopy.description}</p>
                {error ? (
                  <p className="error" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="settings-reset-dialog-actions">
                  <button
                    ref={cancelResetRef}
                    type="button"
                    className="btn btn-ghost"
                    disabled={resetting}
                    onClick={() => setConfirmingReset(null)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={resetting}
                    onClick={() => void resetCopy.run()}
                  >
                    {resetting ? resetCopy.pending : resetCopy.confirm}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      <SignInSheet open={signInOpen} onClose={() => setSignInOpen(false)} />
    </div>
  )
}

/** Hidden where the browser has no notifications (including the iOS app for now). */
function RemindersPanel() {
  const [permission, setPermission] = useState(getReminderPermission)

  useEffect(() => onRemindersChanged(() => setPermission(getReminderPermission())), [])

  if (permission === 'unsupported') return null

  return (
    <section className="panel settings-panel">
      <h2>Reminders</h2>
      {permission === 'granted' ? (
        <p>
          On. You&apos;ll get a notification up to 3 hours before a saved event starts, while Today is
          open. To turn them off, block notifications for this site in your browser settings.
        </p>
      ) : null}
      {permission === 'denied' ? (
        <p>Notifications are blocked for this site. Allow them in your browser settings to get reminders.</p>
      ) : null}
      {permission === 'default' ? (
        <>
          <p>Get a notification before a saved event starts.</p>
          <div className="settings-action-row">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void enableReminders().then(setPermission)}
            >
              Turn on reminders
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}

function AgeSwitch({
  label,
  checked,
  onChange,
}: {
  label: string
  checked: boolean
  onChange: (shown: boolean) => void
}) {
  return (
    <button
      type="button"
      className="age-switch"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="age-switch-label">{label}</span>
      <span className="age-switch-control" aria-hidden="true" />
    </button>
  )
}
