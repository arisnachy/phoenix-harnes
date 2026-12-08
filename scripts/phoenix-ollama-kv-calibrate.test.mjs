import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { kvTrialEnv, selectKvProfile } from './phoenix-ollama-kv-calibrate.mjs'

const baseline = { profile: 'f16', passed: true, elapsedMs: 100, residentBytes: 1000, context: 32768, promptTokens: 20000 }
test('recommends only measured, quality-passing and comparable KV profiles', () => {
  assert.equal(selectKvProfile([baseline, {...baseline, profile:'q8_0', residentBytes:700, elapsedMs:110},
    {...baseline, profile:'q4_0', residentBytes:500, passed:false}]), 'q8_0')
  assert.equal(selectKvProfile([baseline, {...baseline, profile:'q8_0', residentBytes:700, elapsedMs:130}]), 'f16')
  assert.equal(selectKvProfile([baseline, {...baseline, profile:'q8_0', residentBytes:700, context:4096}]), 'f16')
  assert.equal(selectKvProfile([baseline, {...baseline, profile:'q8_0', residentBytes:700, promptTokens:100}]), 'f16')
  assert.equal(selectKvProfile([{...baseline, passed:false}]), null)
})
test('isolates all settings in a child environment and rejects the normal server port', () => {
  const original = { OLLAMA_HOST: '127.0.0.1:11434', OLLAMA_KV_CACHE_TYPE:'f16' }
  const dir = resolve('models')
  const env = kvTrialEnv(original, 19000, dir, 'q8_0')
  assert.equal(env.OLLAMA_HOST, '127.0.0.1:19000')
  assert.equal(env.OLLAMA_KV_CACHE_TYPE, 'q8_0')
  assert.equal(env.OLLAMA_FLASH_ATTENTION, '1')
  assert.equal(env.OLLAMA_NO_CLOUD, '1')
  assert.equal(env.OLLAMA_NUM_PARALLEL, '1')
  assert.equal(original.OLLAMA_KV_CACHE_TYPE, 'f16')
  assert.throws(() => kvTrialEnv(original, 11434, dir, 'q8_0'))
  assert.throws(() => kvTrialEnv(original, 19000, dir, 'unknown'))
})
