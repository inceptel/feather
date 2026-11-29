// Host allowlist (blocks DNS rebinding on reads + writes) and full-origin check
// for state-mutating requests & WebSockets. CLI/sidecar calls without Origin pass.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])

function parseHostHeader(raw) {
  if (!raw || typeof raw !== 'string') return null
  try {
    const u = new URL(`http://${raw.trim()}`)
    return { hostname: u.hostname.toLowerCase(), host: u.host.toLowerCase() }
  } catch { return null }
}

export function createOriginGuard({ publicOrigin = '', publicHost = '' } = {}) {
  let allowedPublicOrigin = ''
  let allowedPublicHost = String(publicHost || '').trim().toLowerCase()
  if (publicOrigin) {
    try {
      const u = new URL(publicOrigin)
      allowedPublicOrigin = u.origin.toLowerCase()
      if (!allowedPublicHost) allowedPublicHost = u.hostname.toLowerCase()
    } catch {}
  }

  function isAllowedHost(req) {
    const parsed = parseHostHeader(req.headers?.host)
    if (!parsed) return false
    if (LOOPBACK_HOSTS.has(parsed.hostname)) return true
    if (allowedPublicHost && (parsed.hostname === allowedPublicHost || parsed.host === allowedPublicHost)) return true
    return false
  }

  function isAllowedOrigin(req) {
    const origin = req.headers?.origin
    if (!origin) return true // non-browser CLI / curl / sidecar
    if (origin === 'null') return false
    let parsedOrigin
    try { parsedOrigin = new URL(origin) } catch { return false }
    if (allowedPublicOrigin && parsedOrigin.origin.toLowerCase() === allowedPublicOrigin) return true
    const reqHost = parseHostHeader(req.headers?.host)
    if (!reqHost) return false
    if (LOOPBACK_HOSTS.has(parsedOrigin.hostname.toLowerCase()) && LOOPBACK_HOSTS.has(reqHost.hostname)) {
      return parsedOrigin.host.toLowerCase() === reqHost.host
    }
    if (allowedPublicHost && parsedOrigin.hostname.toLowerCase() === allowedPublicHost) {
      return parsedOrigin.host.toLowerCase() === reqHost.host
    }
    return false
  }

  function middleware(req, res, next) {
    if (!isAllowedHost(req)) return res.status(403).json({ error: 'forbidden host' })
    const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    if (mutating && !isAllowedOrigin(req)) return res.status(403).json({ error: 'forbidden origin' })
    next()
  }

  function allowUpgrade(req) {
    return isAllowedHost(req) && isAllowedOrigin(req)
  }

  return { isAllowedHost, isAllowedOrigin, middleware, allowUpgrade }
}
