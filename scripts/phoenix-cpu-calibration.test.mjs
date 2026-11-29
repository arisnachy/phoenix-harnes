import test from 'node:test'
import assert from 'node:assert/strict'
import { linuxCpuFeatures, windowsCpuFeatures, threadCandidates, selectCpuThreads } from './phoenix-cpu-calibration.mjs'

test('CPU features distinguish unknown from observed support', () => {
  assert.equal(linuxCpuFeatures('').avx2, null)
  const linux = linuxCpuFeatures('flags : avx avx2 avx512f fma\nflags : avx avx2 fma')
  assert.equal(linux.avx2, true)
  assert.equal(linux.avx512f, false)
  assert.equal(linux.amx_int8, false)
  const windows = windowsCpuFeatures('{"avx":true,"avx2":true,"avx512f":false}')
  assert.equal(windows.avx2, true)
  assert.equal(windows.avx512f, null)
  assert.equal(windows.avx512_vnni, null)
  assert.throws(() => windowsCpuFeatures('bad JSON'))
})

test('bounded thread candidates reserve one logical CPU when possible', () => {
  assert.deepEqual(threadCandidates(1), [1])
  assert.deepEqual(threadCandidates(2), [1])
  assert.deepEqual(threadCandidates(16), [1,7,15])
  assert.deepEqual(threadCandidates(128), [1,16,32])
  assert.deepEqual(threadCandidates(NaN), [1])
})

test('independent measured prefill and decode preferences, fail closed', () => {
  const row = (t,p,n,s) => ({n_threads:t,n_gpu_layers:0,n_prompt:p,n_gen:n,avg_ts:s})
  const rows = [row(1,128,0,20),row(1,0,32,10),row(7,128,0,50),
    row(7,0,32,29.5),row(15,128,0,100),row(15,0,32,30)]
  assert.deepEqual(selectCpuThreads(rows,[1,7,15]).recommended,{generation:7,prefill:15})
  assert.throws(() => selectCpuThreads(rows.slice(1),[1,7,15]))
  assert.throws(() => selectCpuThreads([...rows,rows[0]],[1,7,15]))
  assert.throws(() => selectCpuThreads(rows.map(x=>({...x,n_gpu_layers:1})),[1,7,15]))
  assert.throws(() => selectCpuThreads({},[1]))
  assert.throws(() => selectCpuThreads([],[]))
})
