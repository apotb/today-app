import { Capacitor } from '@capacitor/core'

/** Apple is offered on the website and on iOS. Android, including a future native app, does not show it. */
export const appleSignInAvailable = () => {
  if (Capacitor.getPlatform() === 'android') return false
  if (typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)) return false
  return true
}

export const showGoogleSignIn = (serverEnabled: boolean) => {
  if (!serverEnabled || !import.meta.env.VITE_GOOGLE_CLIENT_ID) return false
  if (Capacitor.getPlatform() === 'ios') return Boolean(import.meta.env.VITE_GOOGLE_IOS_CLIENT_ID)
  return true
}

export const showAppleSignIn = (serverEnabled: boolean) => {
  if (!serverEnabled || !appleSignInAvailable()) return false
  if (Capacitor.getPlatform() === 'ios') return true
  return Boolean(import.meta.env.VITE_APPLE_SERVICES_ID)
}

export const nativeSignIn = () => Capacitor.isNativePlatform()
