// CareQueue Service Worker for PWA & Web Push Notifications
self.addEventListener('install', event => {
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('push', event => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch (err) {
    data = { body: event.data ? event.data.text() : 'You have a queue update.' }
  }

  const title = data.title || '📳 CareQueue Update'
  const options = {
    body: data.body || 'Your token status has been updated.',
    icon: data.icon || '/icon-192.png',
    badge: data.badge || '/badge.png',
    // Gentle, distinct pocket haptic pulse: Buzz - Pause - Buzz - Pause - Long Buzz
    vibrate: [350, 140, 350, 140, 500],
    tag: data.tag || 'carequeue-token-alert',
    renotify: true,
    data: {
      url: data.url || '/',
      tokenNumber: data.tokenNumber || null,
      clinicSlug: data.clinicSlug || null
    },
    actions: [
      { action: 'open_pass', title: '🎫 Open Live Pass' }
    ]
  }

  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const targetUrl = event.notification.data?.url || '/'

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(windowClients => {
      // If a window is already open at the target URL, focus it
      for (let client of windowClients) {
        if (client.url.includes(targetUrl) && 'focus' in client) {
          return client.focus()
        }
      }
      // Otherwise open a new window
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl)
      }
    })
  )
})

