// Keeps the page itself available when the server is briefly unreachable.
//
// Only the shell is kept: the page, its scripts and styles, fonts and the bundled icons. These are
// the same for everyone and hold nothing about anyone's dashboard.
//
// Nothing under /api/ is ever handled here, read from a cache or written to one. That covers
// layouts, statuses, sign-in and uploaded images alike: they belong to whoever is signed in, and a
// shared offline copy would outlive their sign-in. Those requests go straight to the network.
//
// The name changes whenever the rules change, so a new worker drops everything an older one kept
// (version 1 kept a copy of /api/state and of uploaded images).
const CACHE = 'focus-home-shell-v2'
const SHELL = ['/', '/icon.svg', '/manifest.webmanifest']

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

const isApi = (url) => url.pathname === '/api' || url.pathname.startsWith('/api/')

/** Keeps a copy of a shell file. Anything marked private or not-to-be-stored is left alone. */
function keep(req, res) {
  const rule = res.headers.get('Cache-Control') || ''
  if (!res.ok || res.type !== 'basic' || /no-store|private/i.test(rule)) return
  if (isApi(new URL(req.url))) return
  const copy = res.clone()
  caches.open(CACHE).then((c) => c.put(req, copy))
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== location.origin) return
  // Never touched: the browser talks to the server directly.
  if (isApi(url)) return

  if (req.mode === 'navigate') {
    // The page: fresh when the server answers, the kept copy when it does not.
    e.respondWith(
      fetch(req)
        .then((res) => {
          keep(new Request('/'), res)
          return res
        })
        .catch(() => caches.match('/').then((hit) => hit || Response.error())),
    )
    return
  }
  // Scripts, styles, fonts and bundled icons: the kept copy first, refreshed in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const fresh = fetch(req)
        .then((res) => {
          keep(req, res)
          return res
        })
        .catch(() => hit || Response.error())
      return hit || fresh
    }),
  )
})
