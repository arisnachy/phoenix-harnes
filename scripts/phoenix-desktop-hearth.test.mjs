import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recoverDesktopOwner, desktopPlan } from './phoenix-desktop-hearth.mjs'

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
