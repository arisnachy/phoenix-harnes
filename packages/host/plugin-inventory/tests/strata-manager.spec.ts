import { describe, expect, it } from 'vitest'
import { startStrataOperation, strataJobState } from '../src/local-model/strata-manager.ts'

describe('managed Strata operations', () => {
  it('rejects arbitrary commands before spawning any process', () => {
    expect(() => startStrataOperation('shell' as never)).toThrow('Invalid Strata operation')
    expect(strataJobState().phase).toBe('idle')
  })
})
