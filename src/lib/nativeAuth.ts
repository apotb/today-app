import { Capacitor } from '@capacitor/core'

const webClientId = () => import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ''

const canceled = (error: unknown) => {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : ''
  if (code === 'SIGN_IN_CANCELED') return true
  const message = error instanceof Error ? error.message : ''
  return /cancel/i.test(message)
}

export class SignInCanceled extends Error {
  constructor() {
    super('Sign-in canceled.')
    this.name = 'SignInCanceled'
  }
}

export const isSignInCanceled = (error: unknown) =>
  error instanceof SignInCanceled || canceled(error)

/** Google ID token from the native SDK. iOS also needs GIDClientID in Info.plist. */
export const nativeGoogleIdToken = async () => {
  const { GoogleSignIn } = await import('@capawesome/capacitor-google-sign-in')
  try {
    await GoogleSignIn.initialize({ clientId: webClientId() })
    const result = await GoogleSignIn.signIn()
    if (!result.idToken) throw new Error('Google did not return a sign-in token.')
    return result.idToken
  } catch (error) {
    if (canceled(error)) throw new SignInCanceled()
    throw error instanceof Error ? error : new Error('Google sign-in failed.')
  }
}

/** Apple identity token from the system sheet. The token audience is this app's bundle id. */
export const nativeAppleSignIn = async () => {
  const { SignInWithApple } = await import('@capacitor-community/apple-sign-in')
  try {
    const result = await SignInWithApple.authorize({
      clientId: 'com.apotb.today',
      redirectURI: `${window.location.origin}/auth/apple`,
      scopes: 'email name',
    })
    const token = result.response.identityToken
    if (!token) throw new Error('Apple did not return a sign-in token.')
    const name = [result.response.givenName, result.response.familyName].filter(Boolean).join(' ')
    return { idToken: token, fullName: name || null }
  } catch (error) {
    if (canceled(error)) throw new SignInCanceled()
    if (Capacitor.getPlatform() !== 'ios') {
      throw new Error('Apple sign-in is not available on this device.')
    }
    throw error instanceof Error ? error : new Error('Apple sign-in failed.')
  }
}
