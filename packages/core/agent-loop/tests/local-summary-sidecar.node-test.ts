import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { strict as assert } from 'node:assert'
import test from 'node:test'
import { LocalSummarySidecar } from '../src/local-summary-sidecar.ts'

const signal = new AbortController().signal
const install = () => ({ executable: 'ollama.exe', models: 'local-models' })

test('shares the host-owned process and kills it only on last disposal', async () => {
  const child = new EventEmitter() as ChildProcess
  let kills = 0
  child.kill = () => { kills++; return true }
  let starts = 0
  let running = false
  const service = new LocalSummarySidecar(async () => running ? 'ready' : 'refused', install, () => {
    starts++; running = true; return child
  }, async () => undefined)
  const a = service.acquire()
  const b = service.acquire()
  assert.deepEqual(await Promise.all([service.ready(signal), service.ready(signal)]), [true, true])
  assert.equal(starts, 1)
  a(); a(); assert.equal(kills, 0)
  b(); assert.equal(kills, 1)
})

test('never starts for healthy external, incompatible listener or unavailable model', async () => {
  let starts = 0
  for (const status of ['ready', 'unavailable', 'refused'] as const) {
    const service = new LocalSummarySidecar(async () => status, () => undefined, () => {
      starts++; throw Error('unexpected launch')
    })
    const release = service.acquire()
    assert.equal(await service.ready(signal), status === 'ready')
    release()
  }
  assert.equal(starts, 0)
})

test('startup failure is bounded and opt-out cannot spawn a service', async () => {
  let starts = 0
  const service = new LocalSummarySidecar(async () => 'refused', install, () => {
    starts++; throw Error('failed start')
  })
  assert.equal(await service.ready(signal), false)
  assert.equal(starts, 0)
  const release = service.acquire()
  assert.equal(await service.ready(signal), false)
  assert.equal(await service.ready(signal), false)
  assert.equal(starts, 1)
  release()
})
