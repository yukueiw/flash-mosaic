// LightMask service worker: makes the site work offline after a visit, and
// keeps the AI models on the phone once downloaded. It only caches files
// from this site; photos and videos never pass through here (they are read
// from the device, not fetched).

// Bump to drop everything cached when the caching rules change. Model files
// keep their names when replaced, so bump this when a model changes too.
const CACHE = 'lightmask-v1'

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key)
      await self.clients.claim()
    })(),
  )
})

// Big files that never change under the same name: models, model runtimes,
// and the build's hashed assets. Served from the cache once there.
const KEEP = /^\/(models|mediapipe|ort|assets)\//

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  if (KEEP.test(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE)
        const hit = await cache.match(req, { ignoreSearch: true })
        if (hit) return hit
        const res = await fetch(req)
        // Store a copy in the background, so the page still receives the
        // file as it streams in (download progress stays live).
        if (res.ok && res.status === 200) event.waitUntil(cache.put(req, res.clone()))
        return res
      })(),
    )
    return
  }

  // Pages and everything else: the network first, so updates arrive at
  // once; the cached copy when offline.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)
      try {
        const res = await fetch(req)
        if (res.ok && res.status === 200) await cache.put(req, res.clone())
        return res
      } catch {
        const hit = (await cache.match(req, { ignoreSearch: true })) ?? (req.mode === 'navigate' ? await cache.match('/') : undefined)
        if (hit) return hit
        throw new Error('offline and not cached')
      }
    })(),
  )
})
