import { useNavigate } from 'react-router-dom'
import { useEffect, useState } from 'react'
import { api } from '../api/client'
import { PreferenceQuiz } from '../components/PreferenceQuiz'
import { WelcomeSignIn } from '../components/WelcomeSignIn'
import { hasSeenWelcomeSignIn, markWelcomeSignInSeen } from '../lib/onboardingStorage'
import { getSessionId } from '../lib/session'
import type { EventCategory } from '../types/models'
import { getStoredDiscoverySettings } from '../lib/discoverySettings'
import {
  getStoredLocation,
  requestBrowserLocation,
  saveStoredLocation,
  type StoredLocation,
} from '../lib/location'

type Props = {
  onComplete: () => void
}

export function OnboardingPage({ onComplete }: Props) {
  const navigate = useNavigate()
  const [location, setLocation] = useState<StoredLocation | null>(getStoredLocation())
  const [locationError, setLocationError] = useState('')
  const [checkingPermission, setCheckingPermission] = useState(() => getStoredLocation() == null)
  const [welcomeSeen, setWelcomeSeen] = useState(hasSeenWelcomeSignIn)

  useEffect(() => {
    if (!welcomeSeen || location) return
    let cancelled = false
    const skipIfGranted = async () => {
      try {
        if (!navigator.permissions?.query) return
        const status = await navigator.permissions.query({ name: 'geolocation' })
        if (cancelled || status.state !== 'granted') return
        const geo = await requestBrowserLocation()
        if (cancelled) return
        saveStoredLocation(geo)
        setLocation(geo)
      } catch {
        // Permissions API unsupported or geolocation failed — show the allow screen.
      } finally {
        if (!cancelled) setCheckingPermission(false)
      }
    }
    void skipIfGranted()
    return () => {
      cancelled = true
    }
  }, [welcomeSeen, location])

  const skipWelcome = () => {
    markWelcomeSignInSeen()
    setWelcomeSeen(true)
  }

  if (!welcomeSeen) {
    return <WelcomeSignIn onSkip={skipWelcome} />
  }

  const savePreferences = async (categories: EventCategory[]) => {
    const sessionId = getSessionId()
    const settings = getStoredDiscoverySettings()
    const loc = location
    if (!loc) {
      throw new Error('Location is required.')
    }
    await api.savePreferences(sessionId, categories)
    await api.syncEvents(sessionId, loc, settings.radius, settings.unit)
    onComplete()
    navigate('/')
  }

  const enableLocation = async () => {
    try {
      const geo = await requestBrowserLocation()
      saveStoredLocation(geo)
      setLocation(geo)
      setLocationError('')
    } catch (e) {
      setLocationError(e instanceof Error ? e.message : 'Could not get location.')
    }
  }

  if (!location) {
    return (
      <div className="page center-page">
        <section className="onboarding-panel location-step">
          <h1>Find events near you</h1>
          <p className="status location-subtitle">
            Allow location so we can show events in the next 48 hours around you.
          </p>
          {checkingPermission ? (
            <p className="status">Checking location access…</p>
          ) : (
            <div className="location-stack">
              <button type="button" className="btn btn-primary large" onClick={() => void enableLocation()}>
                Allow location access
              </button>
            </div>
          )}
          {locationError ? <p className="error">{locationError}</p> : null}
        </section>
      </div>
    )
  }

  return (
    <div className="page center-page">
      <PreferenceQuiz onSubmit={savePreferences} />
    </div>
  )
}
