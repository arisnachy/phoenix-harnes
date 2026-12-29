import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { MobileDistribution } from '../src/distribution.ts'
import { Pairings } from '../src/protocol.ts'

test('separates short-lived package access from device authorization', async () => {
  let now = 0
  const pairs = new Pairings(() => now)
  const bytes = Buffer.from('test-only')
  const sha = createHash('sha256').update(bytes).digest('hex')
  const config = { address: '10.1.1.2', port: 9443, fingerprint: 'a'.repeat(64), overlay: false }
  assert.throws(() => new MobileDistribution(config, pairs, bytes, '0'.repeat(64)))
  const mobile = new MobileDistribution(config, pairs, bytes, sha, () => now)
  const link = await mobile.download()
  const invitation = await mobile.pair('ws','s',['session.read'])
  assert.match(link.qr,/^data:image\/png;base64,/u)
  assert.notEqual(link.qr, invitation.qr)
  const path = new URL(link.url).pathname
  assert.ok(!link.url.includes(JSON.parse(invitation.manual).token))
  assert.equal(mobile.take(path + '/..'),undefined)
  assert.deepEqual(mobile.take(path),bytes)
  assert.equal(mobile.take(path),undefined)
  const other = await mobile.download()
  now += 121000
  assert.equal(mobile.take(new URL(other.url).pathname),undefined)
})
