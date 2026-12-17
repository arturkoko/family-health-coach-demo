self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('push', (event) => {
  let link = '/'
  let tag = 'tagescheck'
  let title = 'Dein Tagescheck ist bereit'
  try {
    const input = event.data?.json()
    if (typeof input?.tag === 'string') tag = input.tag
    if (input?.notification === 'Eine Erinnerung ist bereit') title = input.notification
    if (typeof input?.link === 'string' && /^\/\?evening=[0-9a-f-]{36}$/.test(input.link)) link = input.link
  } catch { /* The generic notification links to the app. */ }
  event.waitUntil(self.registration.showNotification(title, { data: { link }, tag }))
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow(new URL(event.notification.data.link, self.location.origin).href))
})
