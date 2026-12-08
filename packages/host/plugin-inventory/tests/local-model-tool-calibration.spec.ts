import { describe, expect, it, vi } from 'vitest'
import { calibrationFixtures, isToolCalibration, runToolCalibration, scoreToolCalibration } from '../src/local-model/tool-calibration.js'
import type { LocalContextCalibration, LocalModelCatalogEntry } from '../src/local-model/types.js'

const GiB = 1024 ** 3
const model: LocalModelCatalogEntry = { id: 'ollama:fixture:tools', displayName: 'Fixture', backend: 'ollama', ollamaModel: 'fixture:tools',
  contextWindow: 32768, nativeContextWindow: 262144, sizeBytes: GiB, estimatedRamBytes: 2 * GiB, maxTokens: 512, recommended: false, capabilities: ['tools'] }
const profile: LocalContextCalibration = { key: 'a'.repeat(64), nativeContext: 262144, maxAllocated: 32768, safeContext: 32768,
  samples: [{ context: 32768, bytes: 2 * GiB, vramBytes: 0, freeRam: 4 * GiB }], checkedAt: '2026-12-05T00:00:00Z', stopReason: 'memory' }

describe('synthetic local tool capacity', () => {
  it('rotates target positions and rejects wrong arguments, extra calls and missing evidence', () => {
    expect(calibrationFixtures(64, 0)[0]?.function.name).not.toBe(calibrationFixtures(64, 31)[0]?.function.name)
    const response = { done: true, prompt_eval_count: 400, message: { tool_calls: [{ function: { name: 'leer_archivo', arguments: { query: 'wrong' } } }] } }
    expect(scoreToolCalibration(response, 'leer_archivo', 'informe.txt').correct).toBe(false)
    expect(scoreToolCalibration({ message: { content: 'SIN_HERRAMIENTA' } }, '', '').correct).toBe(false)
  })
  it('certifies only a completely successful prefix and never executes tools', async () => {
    const call = vi.fn(async (_tag: string, _context: number, prompt: string, tools: readonly unknown[]) => {
      const [name, query] = prompt.startsWith('Busca') ? ['buscar_noticias', 'Santiago']
        : prompt.startsWith('Lee') ? ['leer_archivo', 'informe.txt']
          : prompt.startsWith('Consulta') ? ['consultar_clima', 'Santo Domingo'] : ['', '']
      return { done: true, prompt_eval_count: 500, message: name === '' ? { content: 'SIN_HERRAMIENTA' } :
        { tool_calls: [{ function: { name, arguments: { query: tools.length >= 16 ? 'bad' : query } } }] } }
    })
    const result = await runToolCalibration(model, profile, new AbortController().signal, {
      freeMemory: () => 5 * GiB, residency: async () => new Map(), call,
    })
    expect(result.maxTools).toBe(4)
    expect(result.levels.map(l => l.passed)).toEqual([4, 1])
    expect(isToolCalibration(result)).toBe(true)
    for (const invalid of [null, 42, {}, { ...result.levels[0], passed: 5 }]) {
      expect(isToolCalibration({ ...result, levels: [invalid] })).toBe(false)
    }
    expect(call).toHaveBeenCalledTimes(8)
    expect(isToolCalibration({ ...result, maxTools: 64 })).toBe(false)
  })
})

it('does not shrink an already resident 69632-token allocation for tool diagnostics', async () => {
  const large = { ...profile, maxAllocated: 69632, safeContext: 69632,
    samples: [{ context: 69632, bytes: 7 * GiB, vramBytes: 0, freeRam: 3 * GiB }] }
  const call = vi.fn(async () => ({ done: true, prompt_eval_count: 500, message: { content: 'not a call' } }))
  await runToolCalibration(model, large, new AbortController().signal, {
    freeMemory: () => 3 * GiB, residency: async () => new Map([[model.ollamaModel, {
      residentBytes: 7 * GiB, residentVramBytes: 0, residentContextWindow: 69632,
    }]]), call,
  })
  expect(call).toHaveBeenCalledTimes(4)
  expect(call).toHaveBeenCalledWith(model.ollamaModel, 69632, expect.any(String), expect.any(Array), expect.any(AbortSignal))
})
