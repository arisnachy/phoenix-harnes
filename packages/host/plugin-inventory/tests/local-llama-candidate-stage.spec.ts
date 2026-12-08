import { describe, expect, it } from 'vitest'
import { hasMoeCacheFlags } from '../src/local-model/llama-candidate-stage.ts'

describe('native MoE candidate capability probe', () => {
  it('requires all native flags from the actual executable', () => {
    expect(hasMoeCacheFlags('-cmoe, --cpu-moe\n--moe-cache-mib N\n--moe-cache-cpu-share F')).toBe(true)
    expect(hasMoeCacheFlags('--cpu-moe\n--moe-cache-mib N')).toBe(false)
    expect(hasMoeCacheFlags('--cpu-moe-other\n--moe-cache-mib N\n--moe-cache-cpu-share F')).toBe(false)
    expect(hasMoeCacheFlags('ordinary runtime')).toBe(false)
  })
})
