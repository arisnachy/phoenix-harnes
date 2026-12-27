import { describe, expect, it } from 'vitest'
import { isHealthyOpenClawGateway } from '../src/openclaw-runtime.ts'

describe('OpenClaw Gateway health receipt', () => {
  it('requires an explicit positive RPC health result', () => {
    expect(isHealthyOpenClawGateway('{"ok":true,"durationMs":4}')).toBe(true)
    for (const output of ['', 'not JSON', 'null', '[]', '{"ok":false}', '{"ok":"true"}', '{"running":true}', '{"ok":1}']) {
      expect(isHealthyOpenClawGateway(output)).toBe(false)
    }
  })
})
