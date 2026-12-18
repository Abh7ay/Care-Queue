/**
 * Maps Firebase Auth error codes to concise, user-friendly messages.
 */
export function formatAuthError(err, fallback = 'Authentication failed. Please try again.') {
  const code = err?.code || ''
  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.'
    case 'auth/user-disabled':
      return 'This account has been disabled. Contact clinic administration.'
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password.'
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please sign in instead.'
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.'
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a moment and try again.'
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before finishing.'
    case 'auth/popup-blocked':
      return 'Sign-in popup was blocked by your browser. Please allow popups and try again.'
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for Firebase sign-in. Add it in Firebase Console > Authentication > Settings.'
    case 'auth/operation-not-allowed':
      return 'This sign-in method is not enabled in Firebase Authentication yet.'
    case 'auth/network-request-failed':
      return 'Network error while connecting to Firebase. Please check your connection.'
    default:
      return err?.message || fallback
  }
}
