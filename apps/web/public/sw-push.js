globalThis.addEventListener('push', (event) => {
  let payload = {
    title: 'Bambu Sprout',
    body: 'New printer notification',
    tag: 'bambu-sprout-notification',
    url: '/',
  }

  if (event.data) {
    try {
      const parsed = event.data.json()
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title.length > 0
            ? parsed.title
            : payload.title,
          body: typeof parsed.body === 'string'
            ? parsed.body
            : payload.body,
          tag: typeof parsed.tag === 'string' && parsed.tag.length > 0
            ? parsed.tag
            : payload.tag,
          url: typeof parsed.url === 'string' && parsed.url.length > 0
            ? parsed.url
            : payload.url,
        }
      }
    }
    catch {
      const text = event.data.text()
      if (text)
        payload.body = text
    }
  }

  event.waitUntil(
    globalThis.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: payload.tag,
      renotify: true,
      data: {
        url: payload.url,
      },
    }),
  )
})

globalThis.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetPath = event.notification.data?.url || '/'
  const targetUrl = new URL(targetPath, globalThis.location.origin).href

  event.waitUntil(
    globalThis.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(globalThis.location.origin) && 'focus' in client)
          return client.focus()
      }
      if (globalThis.clients.openWindow)
        return globalThis.clients.openWindow(targetUrl)
      return undefined
    }),
  )
})
