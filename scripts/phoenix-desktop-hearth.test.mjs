import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { calibratedPlan, recoverDesktopOwner, desktopPlan, retireDesktopWorker } from './phoenix-desktop-hearth.mjs'

test('desktop native cache follows the active model and measured hardware capacity', () => {
  const id = 'ollama:bonsai-2:4b'
  const profile = { schema: 1, model: id, context: 77824, threads: 8, batch: 1024, micro: 512 }
  const current = { selectedModelId: id, installedModelIds: [id], mode: 'always-on',
    contextCalibrations: { [id]: { safeContext: 172032 } } }
  assert.deepEqual(desktopPlan(profile, current, 16), [id, 77824, 'f16', 1024, 512, 8, 0])
  assert.equal(desktopPlan(profile, current, 4)[5], 4)
  assert.equal(desktopPlan(profile, { ...current, mode: 'off' }, 16), undefined)
  assert.equal(desktopPlan(profile, { ...current, selectedModelId: 'ollama:other' }, 16), undefined)
  assert.equal(desktopPlan({ ...profile, context: 262144 }, current, 16), undefined)
  current.contextCalibrations[id] = { safeContext: 32768, nativeContext: 262144 }
  const memory = { weights: 1212103520, attentionBytes: 2550136832, free: 8 * 1024 ** 3 }
  assert.equal(desktopPlan(profile, current, 16, memory)[1], profile.context)
  assert.equal(desktopPlan(profile, current, 16, { ...memory, free: 4821100789 }), undefined)
  assert.equal(desktopPlan({ ...profile, threads: -2 }, current, 16), undefined)
})

test('Windows tree termination leaves a stale owner but never replaces a live one', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-owner-'))
  const lock = join(root, 'owner'), config = join(root, 'config')
  try {
    writeFileSync(lock, String(process.pid))
    writeFileSync(config, '{}')
    recoverDesktopOwner(lock, config)
    assert.ok(existsSync(config) && existsSync(lock))
    recoverDesktopOwner(lock, config, () => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
    assert.ok(!existsSync(config) && !existsSync(lock))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('owned worker shutdown disconnects and waits for native cleanup before replacement', async () => {
  const worker = new EventEmitter()
  Object.assign(worker, { exitCode: null, signalCode: null, connected: true })
  let disconnected = false
  worker.disconnect = () => { disconnected = true; worker.connected = false }
  let retired = false
  const done = retireDesktopWorker(worker, 1000).then(() => { retired = true })
  assert.equal(disconnected, true)
  await Promise.resolve()
  assert.equal(retired, false)
  worker.exitCode = 0
  worker.emit('exit', 0, null)
  await done
  assert.equal(retired, true)
  const stuck = new EventEmitter()
  Object.assign(stuck, { exitCode: null, signalCode: null, connected: true, disconnect() {} })
  await assert.rejects(retireDesktopWorker(stuck, 5), /Could not confirm/)
})

test('new tags use only measured capacity with a verified memory budget', () => {
  const id = 'ollama:future:8b'
  const state = { selectedModelId: id, installedModelIds: [id], mode: 'always-on',
    contextCalibrations: { [id]: { safeContext: 65536, nativeContext: 131072 } } }
  const GiB = 1024 ** 3
  const memory = { weights: 3 * GiB, full: 2 * GiB, compact: 1.0625 * GiB, free: 7.5 * GiB }
  assert.deepEqual(calibratedPlan(state, 8, memory), [id, 65536, 'q8_0', 512, 256, 4, 0])
  assert.equal(calibratedPlan(state, 8, { ...memory, free: 10 * GiB })[2], 'f16')
  assert.equal(calibratedPlan(state, 8, { ...memory, compact: undefined }), undefined)
  assert.equal(calibratedPlan(state, 8, { ...memory, free: 3 * GiB }), undefined)
  assert.equal(calibratedPlan({ ...state, mode: 'off' }, 8, memory), undefined)
  assert.equal(calibratedPlan({ ...state, installedModelIds: [] }, 8, memory), undefined)
  assert.equal(calibratedPlan({ ...state, contextPreferences: { [id]: 8192 } }, 8, memory), undefined)
  assert.equal(calibratedPlan({ ...state, contextCalibrations: {} }, 8, memory), undefined)
})
