import { describe, it, expect, vi } from 'vitest'
import { runGpuTurn, runGpuTurnEarly } from '../src/local-model/image-gpu-turn.js'

describe('FLUX GPU turn', () => {
  it('restores the same model after a render', async () => {
    const calls: string[] = []
    const hooks = { stop: async () => { calls.push('stop') }, resume: async () => { calls.push('resume') } }
    const r = await runGpuTurn(hooks, async () => { calls.push('render'); return 'png' }, new AbortController().signal)
    expect(r).toBe('png')
    expect(calls).toEqual(['stop', 'render', 'resume'])
  })
  it('restores after failure and does not render a cancelled job', async () => {
    const cancel = new AbortController()
    const hooks = { stop: async () =>{  cancel.abort() }, resume: vi.fn(async () => {}) }
    const render = vi.fn(async () => 'png')
    await expect(runGpuTurn(hooks, render, cancel.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(render).not.toHaveBeenCalled()
    expect(hooks.resume).toHaveBeenCalledOnce()
  })
})
describe('early image delivery', () => {
  it('publishes the completed image before Strata finishes recovering', async () => {
    const thaw = Promise.withResolvers<undefined>()
    const resume = vi.fn(() => thaw.promise)
    const hooks = { stop: vi.fn(async () => {}), resume }
    const result = await runGpuTurnEarly(hooks, async () => 'verified-png', AbortSignal.timeout(1000))
    expect(result.value).toBe('verified-png')
    expect(resume).toHaveBeenCalledOnce()
    let restored = false
    void result.restored.then(() => { restored = true })
    expect(restored).toBe(false)
    thaw.resolve(undefined)
    await result.restored
    expect(restored).toBe(true)
  })
  it('restores the GPU after failure without publishing any file', async () => {
    const hooks = { stop: vi.fn(async () => {}), resume: vi.fn(async () => {}) }
    await expect(runGpuTurnEarly(hooks, () => Promise.reject(new Error('render failed')), AbortSignal.timeout(1000)))
      .rejects.toThrow('render failed')
    expect(hooks.resume).toHaveBeenCalledOnce()
  })
})
