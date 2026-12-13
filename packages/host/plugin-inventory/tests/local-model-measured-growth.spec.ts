import { describe, expect, it, vi } from 'vitest'
import { planLocalOllamaResources, admitMeasuredCpuGrowth, canBootstrapOllamaContext, canTryMappedOllamaBootstrap, canRetryColdMemory, mappedOllamaRunnerOptions, retainMappedOllamaRunner, observeOllamaRunnerPlacement } from '../src/local-model/resource-plan.js'
import { selectOllamaCpuProfile, parseWindowsOllamaGpuEvidence, selectOllamaHardwareOptions, recoverOllamaRunnerReset, rebindUnsafeOllamaResidency } from '../src/local-model/resource-plan.js'
import type { LocalModelCatalogEntry } from '../src/local-model/types.js'

const GiB = 1024 ** 3
const model: LocalModelCatalogEntry = { id: 'ollama:fixture', displayName: 'Fixture', backend: 'ollama',
  ollamaModel: 'fixture', contextWindow: 4096, nativeContextWindow: 262144, maxTokens: 512,
  sizeBytes: 2 * GiB, estimatedRamBytes: 3 * GiB, recommended: false,
  residentContextWindow: 4096, residentBytes: 2 * GiB, residentVramBytes: 0, kvBytesPerToken: 32768 }

describe('automatic native CPU profiles', () => {
  it('scales scratch batch and thread count without exhausting the desktop', () => {
    expect(selectOllamaCpuProfile(16, 5 * GiB)).toEqual({ num_batch: 64, num_thread: 8 })
    expect(selectOllamaCpuProfile(16, 10 * GiB)).toEqual({ num_batch: 128, num_thread: 8 })
    expect(selectOllamaCpuProfile(64, 20 * GiB)).toEqual({ num_batch: 256, num_thread: 32 })
    expect(selectOllamaCpuProfile(NaN, NaN)).toEqual({ num_batch: 32, num_thread: 1 })
    expect(selectOllamaCpuProfile(1, 2 * GiB)).toEqual({ num_batch: 32, num_thread: 1 })
    expect(selectOllamaCpuProfile(128, 40 * GiB)).toEqual({ num_batch: 512, num_thread: 64 })
    expect(selectOllamaCpuProfile(192, 96 * GiB)).toEqual({ num_batch: 1024, num_thread: 96 })
  })

  it('leaves batch and threads to Ollama by default for a resident CPU model', () => {
    const tag = 'fixture:native-default'
    vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', undefined)
    try {
      observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: 0 })
      expect(mappedOllamaRunnerOptions(tag)).toEqual({})
    } finally {
      observeOllamaRunnerPlacement(tag, undefined)
      vi.unstubAllEnvs()
    }
  })

  it('retains the selected profile across repeated residency observations', () => {
    const tag = 'fixture:stable-cpu-profile'
    const resident = { residentBytes: GiB, residentVramBytes: 0 }
    vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
    try {
      observeOllamaRunnerPlacement(tag, resident)
      const selected = mappedOllamaRunnerOptions(tag)
      observeOllamaRunnerPlacement(tag, resident)
      expect(mappedOllamaRunnerOptions(tag)).toEqual(selected)
    } finally {
      observeOllamaRunnerPlacement(tag, undefined)
      vi.unstubAllEnvs()
    }
  })
})

describe('measured local context growth', () => {
  it('admits an intermediate request without charging resident weights twice', () => {
    expect(admitMeasuredCpuGrowth(model, 3.5 * GiB, 16 * GiB)).toBeGreaterThanOrEqual(16384)
  })
  it('does not authorize growth during memory pressure or unknown GPU placement', () => {
    expect(admitMeasuredCpuGrowth(model, 1.48 * GiB, 16 * GiB)).toBe(0)
    expect(admitMeasuredCpuGrowth({ ...model, residentVramBytes: GiB }, 4 * GiB, 16 * GiB)).toBe(0)
  })
})

describe('bounded cold-start negotiation', () => {
  it('uses a verified CPU allocation when an estimated cold load would reject the same model', () => {
    const { residentContextWindow: _context, residentBytes: _bytes, residentVramBytes: _vram, ...cold } = model
    const sized = { ...cold, sizeBytes: 5_780_090_581 }
    const verified = { ...sized, verifiedBootstrapBytes: 5_936_000_000 }
    expect(canBootstrapOllamaContext(sized, 8_681_000_000, 16 * GiB)).toBe(false)
    expect(canBootstrapOllamaContext(verified, 8_681_000_000, 16 * GiB)).toBe(true)
    expect(canBootstrapOllamaContext(verified, 6_557_237_248, 16 * GiB)).toBe(false)
  })

  it('admits only a small unloaded-model probe when startup and reserve fit', () => {
    const { residentContextWindow: _context, residentBytes: _bytes, residentVramBytes: _vram, ...cold } = model
    const exact = { ...cold, sizeBytes: 1_600_000_000 }
    expect(canBootstrapOllamaContext(exact, 5.1 * GiB, 16 * GiB)).toBe(true)
    expect(canBootstrapOllamaContext(exact, 3 * GiB, 16 * GiB)).toBe(false)
    expect(canBootstrapOllamaContext(model, 8 * GiB, 16 * GiB)).toBe(false)
    expect(canBootstrapOllamaContext({ ...exact, sizeBytes: 6 * GiB }, 5.1 * GiB, 16 * GiB)).toBe(false)
  })
})

describe('guarded mapped-weight recovery', () => {
  it('allows a small probe only with independently verified commit and physical headroom', () => {
    const { residentContextWindow: _context, residentBytes: _bytes, residentVramBytes: _vram, ...cold } = model
    const exact = { ...cold, sizeBytes: 5_780_090_581 }
    expect(canBootstrapOllamaContext(exact, 7.24 * GiB, 16 * GiB)).toBe(false)
    expect(canTryMappedOllamaBootstrap(exact, 7.24 * GiB, 16 * GiB, 12 * GiB)).toBe(true)
    expect(canTryMappedOllamaBootstrap(exact, 2.5 * GiB, 16 * GiB, 12 * GiB)).toBe(false)
    expect(canTryMappedOllamaBootstrap(exact, 7.24 * GiB, 16 * GiB, 4 * GiB)).toBe(false)
    expect(canTryMappedOllamaBootstrap(exact, 7.24 * GiB, 16 * GiB, NaN)).toBe(false)
    expect(canTryMappedOllamaBootstrap(model, 7.24 * GiB, 16 * GiB, 12 * GiB)).toBe(false)
  })

  it('keeps a verified mapped runner resident instead of reloading at the preferred maximum', () => {
    const tag = 'fixture:mapped-resident'
    retainMappedOllamaRunner(tag)
    const mapped = { ...model, ollamaModel: tag, contextWindow: 65536, preferredContextWindow: 65536,
      residentContextWindow: 16384 }
    expect(planLocalOllamaResources(mapped, 5000, 8 * GiB, 16 * GiB)).toEqual({
      contextTokens: 16384, keepAlive: '30m',
    })
    expect(planLocalOllamaResources(mapped, 18000, 8 * GiB, 16 * GiB).contextTokens).toBe(20480)
    // Ordinary resident runners also retain a sufficient allocation to preserve KV state.
    expect(planLocalOllamaResources({ ...mapped, ollamaModel: 'fixture:ordinary-resident' }, 5000, 8 * GiB, 16 * GiB).contextTokens).toBe(16384)
    const { residentContextWindow: _context, residentBytes: _bytes, ...cold } = mapped
    expect(planLocalOllamaResources(cold, 5000, 8 * GiB, 16 * GiB).contextTokens).toBe(8192)
  })

  it('does not apply mapped runner options to another model', () => {
    const tag = 'fixture:mapped-probe'
    expect(mappedOllamaRunnerOptions(tag)).toEqual({})
    expect(mappedOllamaRunnerOptions(tag, true)).toEqual({ use_mmap: true, num_batch: 16 })
    retainMappedOllamaRunner(tag)
    expect(mappedOllamaRunnerOptions(tag)).toEqual({ use_mmap: true, num_batch: 16 })
    expect(mappedOllamaRunnerOptions('fixture:other')).toEqual({})
  })
})

describe('cold memory recovery cooldown', () => {
  it('does not repeat an unsuccessful cold load under unchanged pressure', () => {
    expect(canRetryColdMemory(7.51 * GiB, 7.6 * GiB, 1000, 2000)).toBe(false)
    expect(canRetryColdMemory(7.51 * GiB, 8.6 * GiB, 1000, 2000)).toBe(true)
    expect(canRetryColdMemory(5 * GiB, 5.6 * GiB, 1000, 17000)).toBe(true)
    expect(canRetryColdMemory(5 * GiB, 5.1 * GiB, 1000, 17000)).toBe(false)
    expect(canRetryColdMemory(7.51 * GiB, 7.6 * GiB, 1000, 121000)).toBe(true)
    expect(canRetryColdMemory(7.51 * GiB, NaN, 1000, 121000)).toBe(false)
  })
})

describe('Windows Ollama desktop protection', () => {
  it('rejects legacy, unknown and insufficient NVIDIA devices', () => {
    for (const output of ['3.0, 474.44, 2048, 1600', '', 'N/A, 600.1, 12288, 11000',
      '8.6, 470.01, 12288, 11000', '8.6, 600.1, 12288, 13000']) {
      expect(selectOllamaHardwareOptions('win32', parseWindowsOllamaGpuEvidence(output), false)).toEqual({ num_gpu: 0 })
    }
    expect(selectOllamaHardwareOptions('win32', parseWindowsOllamaGpuEvidence('8.6, 600.1, 12288, 1000'), false)).toEqual({ num_gpu: 0 })
  })
  it('allows a supported RTX automatically and falls back during quarantine', () => {
    const evidence = parseWindowsOllamaGpuEvidence('8.6, 600.1, 12288, 10000')
    expect(evidence).toEqual([10000 * 1024 ** 2])
    expect(selectOllamaHardwareOptions('win32', evidence, false)).toEqual({})
    expect(selectOllamaHardwareOptions('win32', evidence, true)).toEqual({ num_gpu: 0 })
    expect(selectOllamaHardwareOptions('linux', [], false)).toEqual({})
    expect(selectOllamaHardwareOptions('darwin', [], false)).toEqual({})
  })
  it('does not authorize automatic placement on mixed unsupported adapters', () => {
    expect(parseWindowsOllamaGpuEvidence('8.6, 600.1, 12288, 10000\n3.0, 474.44, 2048, 1500')).toEqual([])
  })
})

describe('Lightning adaptive Ollama batch policy', () => {
  it('rejects incomplete or invalid CPU allocation evidence', () => {
    const tag = 'fixture:invalid-placement'
    vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
    try {
      for (const observation of [
        { residentVramBytes: 0 },
        { residentBytes: 0, residentVramBytes: 0 },
        { residentBytes: -1, residentVramBytes: 0 },
        { residentBytes: Number.NaN, residentVramBytes: 0 },
        { residentBytes: GiB },
        { residentBytes: GiB, residentVramBytes: GiB / 2 },
      ]) {
        observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: 0 })
        expect([32, 64, 128, 256, 512, 1024]).toContain(mappedOllamaRunnerOptions(tag).num_batch)
        expect(mappedOllamaRunnerOptions(tag).num_thread).toBeGreaterThan(0)
        observeOllamaRunnerPlacement(tag, observation)
        expect(mappedOllamaRunnerOptions(tag)).toEqual({})
      }
    } finally {
      observeOllamaRunnerPlacement(tag, undefined)
      vi.unstubAllEnvs()
    }
  })

  it('bounds retained CPU observations and evicts the oldest without changing mapped recovery', () => {
    const tags = Array.from({ length: 129 }, (_, index) => `fixture:placement-${String(index)}`)
    vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
    try {
      for (const tag of tags) observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: 0 })
      expect(mappedOllamaRunnerOptions('fixture:placement-0')).toEqual({})
      expect([32, 64, 128, 256, 512, 1024]).toContain(mappedOllamaRunnerOptions('fixture:placement-128').num_batch)
      expect(mappedOllamaRunnerOptions('fixture:placement-128').num_thread).toBeGreaterThan(0)
      expect(mappedOllamaRunnerOptions('fixture:placement-128', true)).toEqual({ use_mmap: true, num_batch: 16 })
    } finally {
      for (const tag of tags) observeOllamaRunnerPlacement(tag, undefined)
      vi.unstubAllEnvs()
    }
  })

  it('uses observed placement across arbitrary model families and preserves unknown/GPU defaults', () => {
    const tags = ['fixture:hybrid', 'fixture:transformer', 'fixture:moe']
    try {
      vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
      for (const tag of tags) {
        expect(mappedOllamaRunnerOptions(tag)).toEqual({})
        observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: 0 })
        expect([32, 64, 128, 256, 512, 1024]).toContain(mappedOllamaRunnerOptions(tag).num_batch)
        expect(mappedOllamaRunnerOptions(tag).num_thread).toBeGreaterThan(0)
        expect([32, 64, 128, 256, 512, 1024]).toContain(mappedOllamaRunnerOptions(tag).num_batch)
        expect(mappedOllamaRunnerOptions(tag).num_thread).toBeGreaterThan(0)
        expect(mappedOllamaRunnerOptions(tag, true)).toEqual({ use_mmap: true, num_batch: 16 })
        observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: GiB })
        expect(mappedOllamaRunnerOptions(tag)).toEqual({})
        observeOllamaRunnerPlacement(tag, { residentBytes: GiB, residentVramBytes: 0 })
        vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '0')
        expect(mappedOllamaRunnerOptions(tag)).toEqual({})
        vi.stubEnv('PHOENIX_LOCAL_ADAPTIVE_BATCH', '1')
        observeOllamaRunnerPlacement(tag, undefined)
        expect(mappedOllamaRunnerOptions(tag)).toEqual({})
      }
    } finally {
      for (const tag of tags) observeOllamaRunnerPlacement(tag, undefined)
      vi.unstubAllEnvs()
    }
  })
})

describe('Ollama Windows runner reset recovery', () => {
  const failure = (): Response => new Response(JSON.stringify({ error: 'error reading llama-server response: wsarecv: connection reset' }), { status: 500 })
  const payload = { model: 'fixture:reset', messages: [{ role: 'user', content: 'hola' }],
    tools: [{ type: 'function', function: { name: 'fixture' } }], stream: true, options: { num_ctx: 12288, num_predict: 4096 } }
  it('unloads only the failed model and retries the entire native payload once on CPU', async () => {
    const calls: Record<string, unknown>[] = []
    const result = await recoverOllamaRunnerReset(failure(), payload, async (body) => {
      calls.push(body)
      return new Response('{}', { status: 200 })
    }, new AbortController().signal, true)
    expect(result.recovered).toBe(true)
    expect(calls).toEqual([{ model: 'fixture:reset', messages: [], stream: false, keep_alive: 0 },
      { ...payload, options: { ...payload.options, num_gpu: 0 } }])
    expect(result.response.status).toBe(200)
  })
  it('does not retry unrelated errors, disabled recovery, or a failed unload', async () => {
    const calls: Record<string, unknown>[] = []
    const send = async (body: Record<string, unknown>): Promise<Response> => {
      calls.push(body)
      return new Response('{}', { status: 503 })
    }
    const signal = new AbortController().signal
    expect((await recoverOllamaRunnerReset(new Response('other', { status: 500 }), payload, send, signal, true)).recovered).toBe(false)
    expect((await recoverOllamaRunnerReset(failure(), payload, send, signal, false)).recovered).toBe(false)
    expect((await recoverOllamaRunnerReset(failure(), payload, send, signal, true)).recovered).toBe(false)
    expect(calls).toHaveLength(1)
  })
  it('never loops when the second runner also fails', async () => {
    const calls: Record<string, unknown>[] = []
    const result = await recoverOllamaRunnerReset(failure(), payload, async (body) => {
      calls.push(body)
      return calls.length === 1 ? new Response('{}') : failure()
    }, new AbortController().signal, true)
    expect(result.response.status).toBe(500)
    expect(calls).toHaveLength(2)
  })
})

describe('Ollama CPU residency rebind', () => {
  const payload = { model: 'fixture:resident', messages: [{ role: 'user', content: 'hola' }],
    stream: true, keep_alive: '30m', options: { num_ctx: 12288, num_gpu: 0 } }
  it('does not reload a verified CPU runner or an absent runner', async () => {
    const calls: Record<string, unknown>[] = []
    const send = async (body: Record<string, unknown>): Promise<Response> => {
      calls.push(body)
      return new Response('{}')
    }
    for (const vram of [0, undefined]) {
      expect(await rebindUnsafeOllamaResidency(payload, async () => vram, send, new AbortController().signal)).toBe(false)
    }
    expect(calls).toHaveLength(0)
  })
  it('rebinds a mixed resident with the same context and verifies CPU placement', async () => {
    const calls: Record<string, unknown>[] = []
    const vram = [512 * 1024 ** 2, 0]
    expect(await rebindUnsafeOllamaResidency(payload, async () => vram.shift(), async (body) => {
      calls.push(body)
      return new Response('{}')
    }, new AbortController().signal)).toBe(true)
    expect(calls).toEqual([{ model: payload.model, messages: [], stream: false, keep_alive: 0 },
      { model: payload.model, messages: [], stream: false, options: payload.options, keep_alive: '30m' }])
  })
  it('rejects a runner that remains GPU resident after the rebind', async () => {
    await expect(rebindUnsafeOllamaResidency(payload, async () => 1, async () => new Response('{}'),
      new AbortController().signal)).rejects.toThrow('CPU-only residency')
  })
})
