import { execFileSync } from 'node:child_process'
import { strict as assert } from 'node:assert'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pairings } from '../../../packages/interaction/mobile-access/src/protocol.ts'

const dir = mkdtempSync(join(tmpdir(), 'phoenix-wire-'))
execFileSync('javac', ['-d', dir, 'apps/android/tests/WireProbe.java', 'apps/android/app/src/main/java/ai/phoenix/mobile/MobileWire.java'])
const pairs = new Pairings()
const token = pairs.invite('workspace', 'chat', ['session.read'])
const [key, proof] = execFileSync('java', ['-cp', dir, 'WireProbe', token], { encoding: 'utf8' }).trim().split(/\r?\n/u)
assert.ok(key && proof)
const device = pairs.claim(token, key, proof)
assert.ok(device)
assert.throws(() => pairs.claim(token, key, proof))
console.log('Java P-256 to Node pairing and replay rejection passed')
