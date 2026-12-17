import { expect, it, vi } from 'vitest'
import { releaseExitedStrata } from '../src/local-model/strata-runtime.ts'
import { rewriteOllamaOpenAiBody } from '../src/local-model/proxy.ts'

it('only clears a verified dead lifecycle without terminating a live process', () => {
  const release = vi.fn()
  expect(releaseExitedStrata(process.pid, release)).toBe(false)
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
  try {
    expect(releaseExitedStrata(123, release)).toBe(true)
    expect(probe).toHaveBeenCalledWith(123, 0)
    expect(release).toHaveBeenCalledOnce()
  } finally { probe.mockRestore() }
})
it('leaves native remaining space to each Strata tokenizer while preserving explicit output requests', () => {
  const model = { backend: 'strata' as const, strataId: 'other', strataModelName: 'other', id: 'strata:other',
    contextWindow: 32768, maxTokens: 32767, displayName: 'Other', recommended: false, sizeBytes: 1, estimatedRamBytes: 1 }
  const body = new TextEncoder().encode(JSON.stringify({ max_tokens: 8192, messages: [] }))
  const wire = (adaptive: boolean) => JSON.parse(new TextDecoder().decode(rewriteOllamaOpenAiBody('/chat/completions', body, model, false, adaptive))) as { max_tokens?: number }
  expect(wire(true)).toEqual({ model: 'other', messages: [] })
  expect(wire(false).max_tokens).toBe(8192)
  const effort = (content: string, explicit?: string, role = 'user') => {
    const data = new TextEncoder().encode(JSON.stringify({ messages: [{ role, content }], reasoning_effort: explicit }))
    const bytes = rewriteOllamaOpenAiBody('/chat/completions', data, { ...model, strataModelName: 'qwen4-35b' }, false, true)
    return (JSON.parse(new TextDecoder().decode(bytes)) as { reasoning_effort?: string }).reasoning_effort
  }
  expect(effort('¿Qué puedes hacer?')).toBe('low')
  expect(effort('hola', 'high')).toBe('high')
  expect(effort('hola', undefined, 'tool')).toBeUndefined()
  expect(effort('hola, crea una web')).toBeUndefined()
})
