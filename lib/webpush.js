import { auth, db } from './firebase'
import { collection, addDoc, doc, setDoc, serverTimestamp, query, where, getDocs, deleteDoc } from 'firebase/firestore'

// VAPID Public Key configured via environment variable
export const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || ''

/**
 * Convert a base64 string to a Uint8Array for PushManager
 */
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

/**
 * Check if the browser supports Service Worker and Web Push
 */
export function isPushNotificationSupported() {
  if (typeof window === 'undefined') return false
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

/**
 * Register Service Worker
 */
export async function registerServiceWorker() {
  if (!isPushNotificationSupported()) return null
  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    return registration
  } catch (err) {
    console.warn('Service worker registration notice:', err.message)
    return null
  }
}

/**
 * Get current permission state ('granted' | 'denied' | 'default' | 'unsupported')
 */
export function getNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return Notification.permission
}

/**
 * Subscribe current device to Web Push notifications and save subscription in Firestore & server
 */
export async function subscribeUserToPush({ clinicId, queueEntryId, tokenNumber, patientId, patientPhone }) {
  if (!isPushNotificationSupported()) {
    throw new Error('Web Push notifications are not supported by this browser.')
  }

  // 1. Request permission
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notification permission was denied. Please allow notifications in your browser settings.'
        : 'Notification permission was not granted.'
    )
  }

  // 2. Register Service Worker and subscribe
  const registration = await registerServiceWorker()
  if (!registration) {
    throw new Error('Failed to register notification service worker.')
  }

  let subscription = await registration.pushManager.getSubscription()
  if (!subscription) {
    if (!VAPID_PUBLIC_KEY) {
      throw new Error('Web Push VAPID public key (NEXT_PUBLIC_VAPID_PUBLIC_KEY) is not configured.')
    }
    const convertedVapidKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: convertedVapidKey
    })
  }

  const subJson = subscription.toJSON()

  // 3. Save subscription in Firestore for fast lookup
  if (db && clinicId) {
    try {
      // Key can be based on endpoint hash to avoid duplicates
      const endpointHash = btoa(subJson.endpoint).replace(/[^a-zA-Z0-9]/g, '').slice(0, 40)
      const subDocRef = doc(db, 'push_subscriptions', `${clinicId}_${endpointHash}`)

      await setDoc(subDocRef, {
        clinicId,
        queueEntryId: queueEntryId || null,
        tokenNumber: tokenNumber || null,
        patientId: patientId || null,
        patientPhone: patientPhone || null,
        endpoint: subJson.endpoint,
        keys: subJson.keys,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        updatedAt: serverTimestamp()
      }, { merge: true })
    } catch (err) {
      console.warn('Push subscription firestore sync notice:', err.message)
    }
  }

  // 4. Also register with server API
  try {
    await fetch('/api/web-push/send', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subscription: subJson,
        clinicId,
        queueEntryId,
        tokenNumber,
        patientId,
        patientPhone
      })
    })
  } catch (err) {
    console.warn('Push subscription API registration notice:', err.message)
  }

  return subscription
}

/**
 * Dispatch a push notification to patients via server API
 */
export async function sendWebPushNotification({
  clinicId,
  queueEntryId,
  tokenNumber,
  patientId,
  title,
  body,
  url,
  tag
}) {
  try {
    const headers = { 'Content-Type': 'application/json' }
    if (auth?.currentUser) {
      try {
        const idToken = await auth.currentUser.getIdToken()
        if (idToken) headers.Authorization = `Bearer ${idToken}`
      } catch {}
    }

    const res = await fetch('/api/web-push/send', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        clinicId,
        queueEntryId,
        tokenNumber,
        patientId,
        title,
        body,
        url,
        tag
      })
    })

    const result = await res.json()
    return result
  } catch (err) {
    console.warn('Web push dispatch notice:', err.message)
    return { success: false, error: err.message }
  }
}

