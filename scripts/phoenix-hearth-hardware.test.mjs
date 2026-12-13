import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cudaCachePlan, memoryPlan, cudaDevice, cudaEnv } from './phoenix-hearth-hardware.mjs'

const GiB = 1024 ** 3
test('memory headroom expands checkpoint retention without changing the context', () => {
  assert.deepEqual(memoryPlan(2 * GiB, 3 * GiB, 7 * GiB), { required: 8 * GiB, checkpoints: 8 })
  assert.equal(memoryPlan(2 * GiB, 3 * GiB, 19 * GiB).checkpoints, 19)
  assert.equal(memoryPlan(2 * GiB, 3 * GiB, 128 * GiB).checkpoints, 32)
  assert.deepEqual(memoryPlan(1, undefined, GiB), { checkpoints: 8 })
})
test('only one native CUDA device with sufficient free VRAM may be selected', () => {
  const row = 'CUDA0: Test GPU (16384 MiB, 10100 MiB free)'
  assert.equal(cudaDevice('Available devices:\n  ' + row, 8 * GiB)?.device, 'CUDA0')
  assert.equal(cudaDevice(row, 11 * GiB), undefined)
  assert.equal(cudaDevice(row, undefined), undefined)
  for (const invalid of ['', 'CUDA0: NVS 510 (2048 MiB, 1600 MiB free)', row.replace('CUDA', 'Vulkan'),
    row.replace('10100', '17600'), row + '\nCUDA1: Other (8192 MiB, 4000 MiB free)']) {
    assert.equal(cudaDevice(invalid, GiB), undefined)
  }
})
test('backend DLL selection is child-local and respects Windows path casing', () => {
  const base = { Path: 'existing' }
  const child = cudaEnv(base, 'cuda_v12/ggml-cuda.dll')
  assert.deepEqual(base, { Path: 'existing' })
  assert.equal(child.PATH, undefined)
  assert.ok(child.Path.endsWith('existing'))
  assert.equal(child.GGML_BACKEND_PATH, 'cuda_v12/ggml-cuda.dll')
})

test('selects full precision when possible and Q8 only when it enables a full GPU fit', () => {
  const list = 'CUDA0: Example (12288 MiB, 10100 MiB free)'
  assert.equal(cudaCachePlan(list, 9 * GiB, 7 * GiB)?.kv, 'f16')
  assert.equal(cudaCachePlan(list, 11 * GiB, 9 * GiB)?.kv, 'q8_0')
  assert.equal(cudaCachePlan(list, 11 * GiB, 10 * GiB), undefined)
  assert.equal(cudaCachePlan(list, 11 * GiB, undefined), undefined)
  assert.equal(cudaCachePlan(list, undefined, 7 * GiB), undefined)
})
