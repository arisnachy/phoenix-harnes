import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MobileAccess } from '../src/index.ts'

test('requires explicit activation and rejects unsuitable listeners before accepting clients', async () => {
  const service = new MobileAccess()
  assert.deepEqual(service.status(), { active:false, devices:[] })
  assert.throws(() => service.confirm('unknown'))
  assert.throws(() => service.download())
  await assert.rejects(service.start({ enabled:false } as never))
  await assert.rejects(service.start({ enabled:true, address:'0.0.0.0', port:3080, cert:'untrusted' } as never))
  service.stop()
  assert.equal(service.status().active,false)
})
