import test from 'node:test'
import assert from 'node:assert/strict'
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createWebPush, generatePushKeys } from '../server/core/web-push.js'

const publicV4 = { address: '93.184.216.34', family: 4 }
const publicV6 = { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }

function receiver() {
  const client = createECDH('prime256v1')
  const p256dh = client.generateKeys().toString('base64url')
  const auth = randomBytes(16)
  return {
    subscription: { endpoint: 'https://push.example.org/device/1', keys: { p256dh, auth: auth.toString('base64url') } },
    // Decode the single RFC 8291 record as a receiving push service would.
    read(body) {
      assert.equal(body.readUInt32BE(16), 4096)
      assert.equal(body[20], 65)
      const salt = body.subarray(0, 16)
      const server = body.subarray(21, 86)
      const info = Buffer.concat([Buffer.from('WebPush: info\0'), client.getPublicKey(), server])
      const secret = hkdfSync('sha256', client.computeSecret(server), auth, info, 32)
      const expand = (label, length) => hkdfSync('sha256', secret, salt, 'Content-Encoding: ' + label + '\0', length)
      const decipher = createDecipheriv('aes-128-gcm', expand('aes128gcm', 16), expand('nonce', 12))
      decipher.setAuthTag(body.subarray(-16))
      const data = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()])
      assert.equal(data.at(-1), 2)
      return JSON.parse(data.subarray(0, -1))
    },
  }
}

test('push validates the complete endpoint and subscription before resolving a service', async () => {
  const { subscription } = receiver()
  let lookedUp = 0
  const push = createWebPush({ resolve: async () => { lookedUp++; return [publicV4] } })
  for (const endpoint of [
    null, '', 'not a URL', 'http://push.example.org', 'https://push.example.org:9000/x',
    'https://name~@push.example.org/1', 'https://push.example.org/p#other', 'https://host',
    'https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://device.local/',
  ]) {
    await assert.rejects(push.validate({ ...subscription, endpoint }), { status: 400 })
  }
  for (const keys of [
    null, {}, { ...subscription.keys, auth: 'invalid' }, { ...subscription.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') },
  ]) await assert.rejects(push.validate({ ...subscription, keys }), { status: 400 })
  assert.equal(lookedUp, 0)
  assert.deepEqual(await push.validate({ ...subscription, ignored: true }), subscription)
  assert.equal(lookedUp, 1)
})

test('push rejects non-public or mixed DNS answers and rechecks before every delivery', async () => {
  const { subscription } = receiver()
  let addresses = [publicV4, publicV6], calls = 0
  const push = createWebPush({ resolve: async () => addresses, post() { calls++ } })
  const device = await push.validate(subscription)
  for (const address of ['127.0.0.1','10.2.3.4','192.168.0.2','169.254.169.254','100.64.0.1','172.16.0.1',
    '::1','::ffff:127.0.0.1','fd00::7','fe80::a','64:ff9b::a00:1','2002:a00:1::1','2001:db8::1']) {
    addresses = [publicV4, { address, family: address.includes(':') ? 6 : 4 }]
    await assert.rejects(push.validate(subscription), { status: 400 })
    await assert.rejects(push.send(device, {}, {}, new AbortController().signal), { status: 400 })
  }
  assert.equal(calls, 0)
})

test('a fake service receives a signed request pinned to validated addresses and can decrypt the payload', async () => {
  const { subscription, read } = receiver()
  const keys = generatePushKeys()
  let captured
  const push = createWebPush({
    resolve: async () => [publicV4, publicV6],
    post(url, options, respond) {
      return Object.assign(new EventEmitter(), { end(body) {
        captured = { url, options, body }
        respond({ statusCode: 201, resume() {} })
      } })
    },
  })
  const device = { ...subscription, base: 'https://app.example.org/feather/' }
  const payload = { web_push: 8030, notification: { title: 'The walk', body: 'Which trail? 🥾' } }
  assert.equal(await push.send(device, payload, keys, new AbortController().signal), 201)
  const { options, url, body } = captured
  assert.equal(url.href, device.endpoint)
  assert.equal(options.method, 'POST')
  assert.equal(options.agent, false)
  assert.equal(options.headers['Content-Encoding'], 'aes128gcm')
  options.lookup(url.hostname, { all: true }, (err, addresses) => {
    assert.ifError(err)
    assert.deepEqual(addresses, [publicV4, publicV6])
  })
  options.lookup(url.hostname, { family: 6 }, (_err, address, family) => {
    assert.deepEqual({ address, family }, publicV6)
  })
  const [, token, key] = /^vapid t=(\S+), k=(\S+)$/.exec(options.headers.Authorization)
  const [header, claims, sig] = token.split('.')
  const data = JSON.parse(Buffer.from(claims, 'base64url'))
  assert.equal(data.aud, url.origin)
  assert.equal(data.sub, 'https://app.example.org')
  assert.ok(data.exp > Date.now() / 1000 && data.exp <= Date.now() / 1000 + 86400)
  assert.ok(keys.publicKey === key)
  assert.ok(verify('sha256', Buffer.from(header + '.' + claims),
    { key: createPublicKey(keys.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')))
  assert.deepEqual(read(body), payload)
})
