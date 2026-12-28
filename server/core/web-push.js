// Web Push, RFC 8291 (one aes128gcm record) and RFC 8292 (VAPID).
import { createCipheriv, createECDH, ECDH, generateKeyPairSync, hkdfSync, randomBytes, sign } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import { httpError } from '../config.js'

const decode = value => Buffer.from(value, 'base64url')
const encode = value => Buffer.from(value).toString('base64url')

export function generatePushKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y } = privateKey.export({ format: 'jwk' })
  return {
    publicKey: encode(Buffer.concat([Buffer.from([4]), decode(x), decode(y)])),
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
  }
}

function authorization(aud, origin, keys) {
  const claims = { aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600 }
  if (origin.startsWith('https://')) claims.sub = origin
  const token = [ { typ: 'JWT', alg: 'ES256' }, claims ].map(v => encode(JSON.stringify(v))).join('.')
  const signature = sign('sha256', Buffer.from(token), { key: keys.privateKey, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${token}.${encode(signature)}, k=${keys.publicKey}`
}

function encrypt(payload, keys) {
  const message = Buffer.from(JSON.stringify(payload))
  if (message.length > 3993) throw new Error('Push message too large')
  const client = decode(keys.p256dh)
  const server = createECDH('prime256v1')
  const pub = server.generateKeys()
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), client, pub])
  const ikm = hkdfSync('sha256', server.computeSecret(client), decode(keys.auth), info, 32)
  const salt = randomBytes(16)
  const key = hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16)
  const nonce = hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12)
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  const header = Buffer.alloc(5)
  header.writeUInt32BE(4096)
  header[4] = pub.length
  return Buffer.concat([salt, header, pub, cipher.update(message), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()])
}

// A subscription is untrusted input. Accept only DNS names over HTTPS and
// check *every* answer, including after a restart. Never follow a redirect.
const reserved = new BlockList()
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [addr, bits] = range.split('/')
  reserved.addSubnet(addr, Number(bits), isIP(addr) === 6 ? 'ipv6' : 'ipv4')
}
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')

function publicAddress({ address, family }) {
  if (family === 4 && isIP(address) === 4) return !reserved.check(address)
  return family === 6 && isIP(address) === 6 && !address.includes('%')
    && globalV6.check(address, 'ipv6') && !reserved.check(address, 'ipv6')
}

function endpointUrl(endpoint) {
  const url = typeof endpoint === 'string' && /^https:\/\//i.test(endpoint) && endpoint.length <= 4096 && URL.parse(endpoint)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !url.hostname.includes('.') || isIP(url.hostname) || /[\s\\#]/.test(endpoint)
      || /(?:^|\.)(?:localhost|local|internal)\.?$/i.test(url.hostname)) {
    throw httpError(400, 'Invalid push endpoint.')
  }
  return url
}

function subscriptionKeys(keys) {
  const { auth, p256dh } = keys || {}
  if (typeof auth === 'string' && auth.length === 22 && encode(decode(auth)) === auth
      && typeof p256dh === 'string' && p256dh.length === 87 && encode(decode(p256dh)) === p256dh
      && decode(p256dh)[0] === 4) {
    try {
      ECDH.convertKey(decode(p256dh), 'prime256v1')
      return { p256dh, auth }
    } catch { /* Invalid curve point. Report the same validation error below. */ }
  }
  throw httpError(400, 'Invalid push subscription keys.')
}

export function createWebPush({ resolve = lookup, post = request } = {}) {
  async function addressesFor(url, signal) {
    const cancelled = () => { throw httpError(503, 'The push service took too long to respond.') }
    if (signal.aborted) cancelled()
    let stop
    const timeout = new Promise((_, reject) => {
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
    })
    let addresses
    try {
      addresses = await Promise.race([resolve(url.hostname, { all: true, verbatim: true }), timeout])
    } catch {
      if (signal.aborted) cancelled()
      throw httpError(503, 'Could not reach the push service. Try again.')
    } finally { signal.removeEventListener('abort', stop) }
    if (!addresses.length || !addresses.every(publicAddress)) throw httpError(400, 'Invalid push service address.')
    return addresses
  }

  async function validate(subscription) {
    const url = endpointUrl(subscription?.endpoint)
    const keys = subscriptionKeys(subscription.keys)
    await addressesFor(url, AbortSignal.timeout(10_000))
    return { endpoint: subscription.endpoint, keys }
  }

  async function send(device, payload, keys, signal) {
    const url = endpointUrl(device.endpoint)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    const addresses = await addressesFor(url, deadline)
    const body = encrypt(payload, subscriptionKeys(device.keys))
    const headers = {
      TTL: '86400', 'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm', 'Content-Length': body.length,
      Authorization: authorization(url.origin, new URL(device.base).origin, keys),
    }
    // Pin this connection to the checked results while keeping the original
    // hostname for TLS. Do not reuse sockets or do a second DNS lookup.
    function pinned(_host, options, callback) {
      if (options.all) return callback(null, addresses)
      const entry = addresses.find(a => !options.family || a.family === options.family) || addresses[0]
      callback(null, entry.address, entry.family)
    }
    return new Promise((resolve, reject) => {
      const req = post(url, { method: 'POST', agent: false, headers, lookup: pinned, signal: deadline }, res => {
        res.resume()
        resolve(res.statusCode)
      })
      req.on('error', reject)
      req.end(body)
    })
  }

  return { validate, send }
}
