/** Only called from a successfully authenticated POS; never pre-cache admin URLs. */
export async function primePosShell(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || process.env.NODE_ENV !== 'production') return false
  try {
    let persisted = false
    if (navigator.storage?.persist) {
      // Eviction protection is best effort. The POS never promises durability
      // across cleared browser storage or private browsing.
      persisted = await navigator.storage.persist().catch(() => false)
    }
    const reg = await navigator.serviceWorker.register('/pos-offline-sw.js', { scope: '/pos' })
    const active = reg.active ?? (await navigator.serviceWorker.ready).active
    if (!active) return false
    const assets = performance.getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((asset) => {
        const url = new URL(asset)
        return url.origin === location.origin && url.pathname.startsWith('/_next/static/')
      })
    const channel = new MessageChannel()
    return await new Promise((resolve) => {
      const timer = setTimeout(() => { channel.port1.close(); resolve(false) }, 4500)
      channel.port1.onmessage = (event) => {
        clearTimeout(timer)
        channel.port1.close()
        resolve(Boolean(event.data?.ready && persisted))
      }
      active.postMessage({ type: 'POS_PRIME', assets }, [channel.port2])
    })
  } catch {
    return false
  }
}
