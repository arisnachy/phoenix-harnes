import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseExpertGpuEvidence,expertResourceProfile } from '../src/local-experts/hardware.ts'

test('exact single CUDA device measured with stable hardware identity and free-byte evidence',()=>{
  const x=parseExpertGpuEvidence('0, GPU-1234abcd-1234-1234-1234-123456789abc, 621.47, 12288, 11100\r\n')
  assert.ok(x)
  assert.equal(x.freeBytes,11100*1024**2)
  assert.equal(x.totalBytes,12288*1024**2)
  assert.equal(x.index,0)
  assert.equal(parseExpertGpuEvidence('0, GPU-1234abcd-1234-1234-1234-123456789abc, 621.47, 12288, N/A'),undefined)
  assert.equal(parseExpertGpuEvidence('0, GPU-1234abcd-1234-1234-1234-123456789abc, 621.47, 12288, 13000'),undefined)
  assert.equal(parseExpertGpuEvidence('0, GPU-1234abcd-1234-1234-1234-123456789abc, 621.47, 12288, 11100\n1, GPU-1234ffaa-1234-1234-1234-123456789abc, 621.47, 12288, 11100'),undefined)
  assert.equal(parseExpertGpuEvidence('0, GPU-1234abcd-1234-1234-1234-123456789abc, 621.47, 12288, 5000')?.hardwareHash,x.hardwareHash)
})
test('candidate resource profiles use fixed high precision weights and explicit thresholds',()=>{
  assert.ok(expertResourceProfile('medgemma-image').minimumAvailableBytes>expertResourceProfile('medgemma-fast').minimumAvailableBytes)
  assert.ok(expertResourceProfile('music-original').minimumGpuBytes>expertResourceProfile('ecg-signal').minimumGpuBytes)
})
