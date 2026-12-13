/* POS-only app shell. Do not cache API calls, auth, admin pages, or Supabase data. */
const SHELL = 'mk-pos-shell-1'
const STATIC = 'mk-pos-static-1'
const posUrl = new URL('/pos', self.location.origin).href

function sameOriginStatic(raw) {
  const url = new URL(raw, self.location.origin)
  return url.origin === self.location.origin && url.pathname.startsWith('/_next/static/')
}

async function cacheShellAsset(raw) {
  const url = new URL(raw, self.location.origin)
  if (!sameOriginStatic(url.href)) throw new Error('Invalid POS boot asset')
  const cache = await caches.open(STATIC)
  if (await cache.match(url.href)) return
  const response = await fetch(url.href, { credentials: 'omit', mode: 'same-origin', redirect: 'error' })
  if (!response.ok || response.redirected) throw new Error('POS asset could not be cached')
  await cache.put(url.href, response)
}

async function saveShell(response) {
  if (!response.ok || response.redirected || !response.headers.get('Content-Type')?.includes('text/html')) throw new Error('Invalid POS shell')
  // The route's HTML is a client-role-gated shell; no authenticated datasets or
  // cookies are copied. Ensure its immutable scripts exist before replacing it.
  const html = await response.clone().text()
  const paths = [...new Set(html.match(/\/_next\/static\/[^"'<>\s\\]+\.(?:js|css)(?:\?[^"'<>\s\\]*)?/g) ?? [])]
  if (paths.length === 0) throw new Error('POS shell has no boot assets')
  await Promise.all(paths.map((path) => cacheShellAsset(path.replaceAll('&amp;', '&'))))
  const shell = await caches.open(SHELL)
  const contentType = response.headers.get('Content-Type')
  await shell.put(posUrl, new Response(html, {
    headers: { 'Content-Type': contentType || 'text/html; charset=utf-8' },
  }))
}

self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('message', (event) => {
  if (event.origin !== self.location.origin || event.data?.type !== 'POS_PRIME' || !event.source?.url) return
  const source = new URL(event.source.url)
  if (source.origin !== self.location.origin || source.pathname !== '/pos') return
  // Boot assets come from the actual POS shell. The fetch handler caches static
  // chunks requested by the browser; messages never supply fetch destinations.
  event.waitUntil(fetch(posUrl, { cache: 'no-store' }).then(saveShell)
    .then(() => event.ports[0]?.postMessage({ ready: true }))
    .catch(() => event.ports[0]?.postMessage({ ready: false })))
})
self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.mode === 'navigate' && url.pathname === '/pos') {
    const network = fetch(request)
    event.waitUntil(network.then((response) => saveShell(response.clone())).catch(() => {}))
    event.respondWith(Promise.race([
      network.then((response) => {
        if (response.status >= 500) throw new Error('POS server unreachable')
        return response
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Unreachable')), 3500)),
    ]).catch(async () => {
      const cache = await caches.open(SHELL)
      return await cache.match(posUrl) || new Response(
        'Counter POS wasn’t prepared for offline use on this browser. Reconnect and open Counter POS once.',
        { headers: { 'Content-Type': 'text/plain; charset=utf-8' }, status: 503 },
      )
    }))
    return
  }
  if (sameOriginStatic(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(STATIC)
      const cached = await cache.match(request)
      if (cached) return cached
      const response = await fetch(request)
      if (response.ok && !response.redirected) await cache.put(request, response.clone())
      return response
    })())
  }
})
